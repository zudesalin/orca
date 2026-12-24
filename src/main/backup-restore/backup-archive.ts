import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate'
import {
  BACKUP_FORMAT,
  BACKUP_MANIFEST_ENTRY,
  BACKUP_MAX_ENTRIES,
  BACKUP_MAX_FILE_BYTES,
  BACKUP_MAX_MANIFEST_BYTES,
  BACKUP_MAX_TOTAL_BYTES,
  BackupManifestSchema,
  type BackupManifest,
  type BackupSummary
} from '../../shared/backup-restore/backup-restore-contract'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { BackupRestoreError, errorMessage } from './backup-restore-errors'
import { assertAllowedArchiveEntryName } from './backup-archive-paths'
import { readArchiveEdges, writeAllSync } from './backup-archive-io'
import {
  summaryFromManifest,
  validateManifestFiles,
  validateManifestVersions
} from './backup-archive-manifest'

export { summaryFromManifest } from './backup-archive-manifest'
export { writeBackupArchive, type BackupArchiveWriteParams } from './backup-archive-write'

type ObservedEntry = { size: number; sha256: string }

export type BackupArchiveReadResult = {
  manifest: BackupManifest
  summary: BackupSummary
}

export type BackupArchiveReadParams = {
  backupPath: string
  extractDirectory?: string
}

export async function readAndValidateBackupArchive(
  params: BackupArchiveReadParams
): Promise<BackupArchiveReadResult> {
  const { backupPath, extractDirectory } = params
  if (!backupPath) {
    throw new BackupRestoreError('invalid-backup-path')
  }
  if (!existsSync(backupPath)) {
    throw new BackupRestoreError('not-found')
  }
  let stats
  try {
    stats = lstatSync(backupPath)
  } catch {
    throw new BackupRestoreError('not-found')
  }
  if (!stats.isFile()) {
    throw new BackupRestoreError('invalid-backup-path')
  }
  const edges = readArchiveEdges(backupPath)
  if (!edges.startsWithZip) {
    throw new BackupRestoreError('not-a-zip')
  }
  if (!edges.endsWithEocd) {
    throw new BackupRestoreError('corrupt-archive', 'missing end of central directory')
  }

  const observed = new Map<string, ObservedEntry>()
  const seenNames = new Set<string>()
  const manifestState: { bytes: Buffer | null } = { bytes: null }
  let fatalError: Error | null = null
  let totalBytes = 0
  let entryCount = 0
  const openDescriptors = new Set<number>()

  const closeOpenDescriptors = (): void => {
    for (const fd of openDescriptors) {
      try {
        closeSync(fd)
      } catch {
        // Ignore close failures during abort.
      }
    }
    openDescriptors.clear()
  }

  const unzip = new Unzip()
  unzip.register(UnzipInflate)
  unzip.register(UnzipPassThrough)
  unzip.onfile = (file) => {
    if (fatalError) {
      file.terminate()
      return
    }
    try {
      assertAllowedArchiveEntryName(file.name)
      if (seenNames.has(file.name)) {
        throw new BackupRestoreError('manifest-mismatch', `duplicate ${file.name}`)
      }
      seenNames.add(file.name)
      entryCount += 1
      if (entryCount > BACKUP_MAX_ENTRIES) {
        throw new BackupRestoreError('corrupt-archive', 'too many entries')
      }
    } catch (error) {
      fatalError = error instanceof Error ? error : new Error(String(error))
      file.terminate()
      return
    }
    const isManifest = file.name === BACKUP_MANIFEST_ENTRY
    const manifestChunks: Buffer[] = []
    let fd: number | null = null
    if (!isManifest && extractDirectory) {
      const target = join(extractDirectory, ...file.name.split('/'))
      if (relativePathInsideRoot(extractDirectory, target) === null) {
        fatalError = new BackupRestoreError('unsafe-path', file.name)
        file.terminate()
        return
      }
      try {
        mkdirSync(dirname(target), { recursive: true })
        fd = openSync(target, 'wx')
        openDescriptors.add(fd)
      } catch (error) {
        fatalError = new BackupRestoreError(
          'restore-failed',
          `${file.name}: ${errorMessage(error)}`
        )
        file.terminate()
        return
      }
    }
    const hash = isManifest ? null : createHash('sha256')
    let size = 0
    let finalized = false
    file.ondata = (error, data, final) => {
      if (fatalError || finalized) {
        return
      }
      if (error) {
        fatalError = new BackupRestoreError('corrupt-archive', error.message)
        if (fd !== null) {
          openDescriptors.delete(fd)
          try {
            closeSync(fd)
          } catch {}
          fd = null
        }
        return
      }
      const chunk = data ?? new Uint8Array(0)
      if (chunk.byteLength > 0) {
        size += chunk.byteLength
        totalBytes += chunk.byteLength
        if (totalBytes > BACKUP_MAX_TOTAL_BYTES || size > BACKUP_MAX_FILE_BYTES) {
          fatalError = new BackupRestoreError('corrupt-archive', 'archive is too large')
          if (fd !== null) {
            openDescriptors.delete(fd)
            try {
              closeSync(fd)
            } catch {}
            fd = null
          }
          return
        }
        if (isManifest) {
          if (size > BACKUP_MAX_MANIFEST_BYTES) {
            fatalError = new BackupRestoreError('invalid-manifest', 'manifest is too large')
            return
          }
          manifestChunks.push(Buffer.from(chunk))
        } else {
          hash?.update(chunk)
          if (fd !== null) {
            const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
            try {
              writeAllSync(fd, buffer)
            } catch (writeError) {
              fatalError = new BackupRestoreError(
                'restore-failed',
                `${file.name}: ${errorMessage(writeError)}`
              )
            }
          }
        }
      }
      if (final) {
        finalized = true
        if (fd !== null) {
          openDescriptors.delete(fd)
          try {
            closeSync(fd)
          } catch {}
          fd = null
        }
        if (fatalError) {
          return
        }
        if (isManifest) {
          manifestState.bytes = Buffer.concat(manifestChunks)
        } else {
          observed.set(file.name, {
            size,
            sha256: hash?.digest('hex') ?? ''
          })
        }
      }
    }
    file.start()
  }

  try {
    for await (const chunk of createReadStream(backupPath)) {
      unzip.push(new Uint8Array(chunk), false)
      if (fatalError) {
        throw fatalError
      }
    }
    unzip.push(new Uint8Array(0), true)
    if (fatalError) {
      throw fatalError
    }
  } catch (error) {
    closeOpenDescriptors()
    if (error instanceof BackupRestoreError) {
      throw error
    }
    throw new BackupRestoreError('corrupt-archive', errorMessage(error))
  } finally {
    closeOpenDescriptors()
  }

  const manifestBytes = manifestState.bytes
  if (manifestBytes === null) {
    throw new BackupRestoreError('missing-manifest')
  }
  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(manifestBytes.toString('utf8'))
  } catch {
    throw new BackupRestoreError('invalid-manifest')
  }
  const parsed = BackupManifestSchema.safeParse(rawManifest)
  if (!parsed.success) {
    throw new BackupRestoreError('invalid-manifest')
  }
  const manifest: BackupManifest = parsed.data
  if (manifest.format !== BACKUP_FORMAT) {
    throw new BackupRestoreError('invalid-manifest')
  }
  validateManifestVersions(manifest)
  const expectedFiles = validateManifestFiles(manifest)

  for (const [path, expected] of expectedFiles) {
    const actual = observed.get(path)
    if (!actual) {
      throw new BackupRestoreError('manifest-mismatch', `missing ${path}`)
    }
    if (actual.size !== expected.size) {
      throw new BackupRestoreError('size-mismatch', path)
    }
    if (actual.sha256 !== expected.sha256) {
      throw new BackupRestoreError('checksum-mismatch', path)
    }
  }
  for (const path of observed.keys()) {
    if (!expectedFiles.has(path)) {
      throw new BackupRestoreError('manifest-mismatch', `unexpected ${path}`)
    }
  }

  return { manifest, summary: summaryFromManifest(backupPath, manifest) }
}
