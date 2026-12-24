import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { expect } from 'vitest'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BackupManifestSchema,
  type BackupManifest,
  type BackupRestoreErrorCode
} from '../../shared/backup-restore/backup-restore-contract'
import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import { PROFILE_STATE_DATABASE_SCHEMA_VERSION } from '../persistence/profile-state/database/profile-state-database-schema'
import { isBackupRestoreError } from './backup-restore-errors'

export {
  FIXED_NOW,
  PROFILE_ID,
  SECRET_LEGACY_DATA,
  cleanupTestRoots,
  createEnv,
  createSimpleDatabase,
  populateDestination,
  populateSource,
  queryRows,
  writeLegacyData,
  writeProfileStateDatabase
} from './backup-restore-test-data'

export type TestArchiveFileMap = Record<string, string | Uint8Array>

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

export function buildTestArchive(
  zipPath: string,
  files: TestArchiveFileMap,
  options: {
    manifestOverrides?: Partial<BackupManifest>
    fileOverrides?: Partial<BackupManifest['files'][number]>[]
    extraEntries?: TestArchiveFileMap
    rawManifest?: string
  } = {}
): void {
  const zippable: Record<string, Uint8Array> = {}
  const fileEntries: BackupManifest['files'] = []
  for (const [path, content] of Object.entries(files)) {
    const bytes = typeof content === 'string' ? strToU8(content) : content
    zippable[path] = bytes
    fileEntries.push({
      path,
      size: bytes.byteLength,
      sha256: sha256Hex(bytes),
      kind: path.endsWith('.json') ? 'json' : 'sqlite'
    })
  }
  for (const [index, override] of (options.fileOverrides ?? []).entries()) {
    if (fileEntries[index]) {
      fileEntries[index] = { ...fileEntries[index], ...override }
    }
  }
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: '2.0.0',
    schemaVersion: SCHEMA_VERSION,
    profileStateSchemaVersion: PROFILE_STATE_DATABASE_SCHEMA_VERSION,
    createdAt: '2026-12-01T00:00:00.000Z',
    sourcePlatform: 'win32',
    sourcePlatformLabel: 'Windows',
    stats: {
      bots: 0,
      projects: 0,
      worktrees: 0,
      botItems: 0,
      chatSessions: 0,
      runs: 0
    },
    files: fileEntries,
    redactedSecrets: [],
    excluded: { credentials: [], runtime: [] },
    ...options.manifestOverrides
  }
  zippable['manifest.json'] = strToU8(options.rawManifest ?? JSON.stringify(manifest))
  for (const [path, content] of Object.entries(options.extraEntries ?? {})) {
    zippable[path] = typeof content === 'string' ? strToU8(content) : content
  }
  writeFileSync(zipPath, zipSync(zippable))
}

export function expectBackupError(
  promise: Promise<unknown>,
  code: BackupRestoreErrorCode
): Promise<void> {
  return promise.then(
    () => {
      throw new Error(`Expected backup error ${code} but the promise resolved.`)
    },
    (error: unknown) => {
      if (!isBackupRestoreError(error, code)) {
        throw error
      }
      expect(error.code).toBe(code)
    }
  )
}

export function readZipEntries(zipPath: string): Record<string, Uint8Array> {
  return unzipSync(new Uint8Array(readFileSync(zipPath)))
}

export function readManifestFromZip(zipPath: string): BackupManifest {
  const entries = readZipEntries(zipPath)
  return BackupManifestSchema.parse(
    JSON.parse(Buffer.from(entries['manifest.json']).toString('utf8'))
  )
}

export function extractEntryToTemp(
  root: string,
  zipPath: string,
  entry: string,
  name: string
): string {
  const entries = readZipEntries(zipPath)
  const bytes = entries[entry]
  if (!bytes) {
    throw new Error(`Missing zip entry ${entry}`)
  }
  const target = join(root, name)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
  return target
}
