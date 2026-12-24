import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  type BackupManifest,
  type BackupSummary
} from '../../shared/backup-restore/backup-restore-contract'
import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import { PROFILE_STATE_DATABASE_SCHEMA_VERSION } from '../persistence/profile-state/database/profile-state-database-schema'
import { renameDurable } from '../filesystem/durable-file-write'
import { summaryFromManifest, writeBackupArchive } from './backup-archive'
import {
  BACKUP_EXCLUDED_NOTICE,
  collectBackupInventory,
  createBackupWorkDirectory
} from './backup-inventory'
import { BackupRestoreError, errorMessage } from './backup-restore-errors'
import { errorCode } from './backup-restore-value'
import {
  getBackupRestorePaths,
  platformLabel,
  resolveActiveProfile,
  type BackupRestoreEnvironment
} from './backup-restore-paths'

export type BackupExportParams = BackupRestoreEnvironment & {
  backupPath: string
  recordStatus?: boolean
}

export function normalizeBackupPath(value: string): string {
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new BackupRestoreError('invalid-backup-path')
  }
  try {
    if (!lstatSync(trimmed).isFile()) {
      throw new BackupRestoreError('invalid-backup-path')
    }
  } catch (error) {
    if (error instanceof BackupRestoreError) {
      throw error
    }
    if (errorCode(error) !== 'ENOENT') {
      throw new BackupRestoreError('invalid-backup-path')
    }
  }
  return trimmed
}

export function compactTimestamp(timestamp: number): string {
  const date = new Date(timestamp)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-${pad(
    date.getUTCHours()
  )}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
}

export async function writeBackupExportInternal(
  env: BackupRestoreEnvironment,
  backupPath: string
): Promise<{ backupPath: string; summary: BackupSummary; sizeBytes: number }> {
  const paths = getBackupRestorePaths(env.userDataPath)
  mkdirSync(paths.workRoot, { recursive: true })
  const workDirectory = createBackupWorkDirectory(paths.workRoot)
  const targetDirectory = dirname(backupPath)
  mkdirSync(targetDirectory, { recursive: true })
  const tmpZipPath = join(targetDirectory, `.${basename(backupPath)}.${randomUUID()}.tmp`)
  try {
    const inventory = collectBackupInventory(env, workDirectory)
    const profile = resolveActiveProfile(env.userDataPath)
    const manifestBase: Omit<BackupManifest, 'files'> = {
      format: BACKUP_FORMAT,
      formatVersion: BACKUP_FORMAT_VERSION,
      appVersion: env.appVersion || '0.0.0',
      schemaVersion: SCHEMA_VERSION,
      profileStateSchemaVersion: PROFILE_STATE_DATABASE_SCHEMA_VERSION,
      createdAt: new Date(env.now()).toISOString(),
      sourcePlatform: env.platform,
      sourcePlatformLabel: platformLabel(env.platform),
      ...(profile.profileId ? { sourceProfileId: profile.profileId } : {}),
      ...(profile.profileName ? { sourceProfileName: profile.profileName } : {}),
      stats: inventory.stats,
      redactedSecrets: inventory.redactedSecrets,
      excluded: {
        credentials: [...BACKUP_EXCLUDED_NOTICE.credentials],
        runtime: [...BACKUP_EXCLUDED_NOTICE.runtime]
      }
    }
    const { manifest, sizeBytes } = await writeBackupArchive({
      zipPath: tmpZipPath,
      entries: inventory.entries,
      manifestBase
    })
    await renameDurable(tmpZipPath, backupPath)
    return {
      backupPath,
      summary: summaryFromManifest(backupPath, manifest),
      sizeBytes
    }
  } finally {
    rmSync(tmpZipPath, { force: true })
    rmSync(workDirectory, { recursive: true, force: true })
  }
}

export function cleanupExportError(error: unknown): BackupRestoreError {
  return error instanceof BackupRestoreError
    ? error
    : new BackupRestoreError('backup-failed', errorMessage(error))
}
