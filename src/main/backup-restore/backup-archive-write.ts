import { createHash } from 'node:crypto'
import { closeSync, createReadStream, fsyncSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { dirname } from 'node:path'
import { Zip, ZipDeflate, ZipPassThrough } from 'fflate'
import {
  BACKUP_MANIFEST_ENTRY,
  type BackupFileEntry,
  type BackupManifest
} from '../../shared/backup-restore/backup-restore-contract'
import type { BackupInventoryEntry } from './backup-inventory'
import { BackupRestoreError, errorMessage } from './backup-restore-errors'
import { assertAllowedBackupPayloadPath } from './backup-archive-paths'
import { writeAllSync } from './backup-archive-io'

const DEFLATED_KINDS = new Set(['json', 'markdown', 'text'])

export type BackupArchiveWriteParams = {
  zipPath: string
  entries: readonly BackupInventoryEntry[]
  manifestBase: Omit<BackupManifest, 'files'>
}

export async function writeBackupArchive(
  params: BackupArchiveWriteParams
): Promise<{ manifest: BackupManifest; sizeBytes: number }> {
  const { zipPath, entries, manifestBase } = params
  mkdirSync(dirname(zipPath), { recursive: true })
  const fd = openSync(zipPath, 'wx')
  let closed = false
  try {
    let zipError: Error | null = null
    const zip = new Zip((error, data) => {
      if (error) {
        zipError ??= error
        return
      }
      if (data && data.byteLength > 0 && !zipError) {
        try {
          writeAllSync(fd, data)
        } catch (writeError) {
          zipError ??= writeError instanceof Error ? writeError : new Error(String(writeError))
        }
      }
    })
    const files: BackupFileEntry[] = []
    for (const entry of entries) {
      assertAllowedBackupPayloadPath(entry.archivePath)
      const zipEntry = DEFLATED_KINDS.has(entry.kind)
        ? new ZipDeflate(entry.archivePath, { level: 1 })
        : new ZipPassThrough(entry.archivePath)
      zip.add(zipEntry)
      const hash = createHash('sha256')
      let size = 0
      try {
        for await (const chunk of createReadStream(entry.sourcePath)) {
          const bytes = new Uint8Array(chunk)
          size += bytes.byteLength
          hash.update(bytes)
          zipEntry.push(bytes, false)
          if (zipError) {
            throw zipError
          }
        }
      } catch (error) {
        throw new BackupRestoreError(
          'backup-failed',
          `${entry.archivePath}: ${errorMessage(error)}`
        )
      }
      zipEntry.push(new Uint8Array(0), true)
      if (zipError) {
        throw zipError
      }
      files.push({
        path: entry.archivePath,
        size,
        sha256: hash.digest('hex'),
        kind: entry.kind
      })
    }
    const manifest: BackupManifest = { ...manifestBase, files }
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
    const manifestEntry = new ZipDeflate(BACKUP_MANIFEST_ENTRY, { level: 1 })
    zip.add(manifestEntry)
    manifestEntry.push(new Uint8Array(manifestBytes), true)
    zip.end()
    if (zipError) {
      throw zipError
    }
    fsyncSync(fd)
    closeSync(fd)
    closed = true
    const sizeBytes = lstatSync(zipPath).size
    return { manifest, sizeBytes }
  } finally {
    if (!closed) {
      try {
        closeSync(fd)
      } catch {
        // File may already be closed.
      }
    }
  }
}
