import {
  BACKUP_FORMAT_VERSION,
  BACKUP_MANIFEST_ENTRY,
  type BackupFileEntry,
  type BackupManifest,
  type BackupSummary
} from '../../shared/backup-restore/backup-restore-contract'
import { PROFILE_STATE_DATABASE_SCHEMA_VERSION } from '../persistence/profile-state/database/profile-state-database-schema'
import { SCHEMA_VERSION } from '../../shared/orca-profiles/constants'
import { BackupRestoreError } from './backup-restore-errors'
import { assertAllowedBackupPayloadPath, validateArchiveEntryPath } from './backup-archive-paths'

export function summaryFromManifest(backupPath: string, manifest: BackupManifest): BackupSummary {
  let totalBytes = 0
  for (const file of manifest.files) {
    totalBytes += file.size
  }
  return {
    backupPath,
    createdAt: manifest.createdAt,
    appVersion: manifest.appVersion,
    schemaVersion: manifest.schemaVersion,
    profileStateSchemaVersion: manifest.profileStateSchemaVersion,
    sourcePlatform: manifest.sourcePlatform,
    sourcePlatformLabel: manifest.sourcePlatformLabel,
    sourceProfileId: manifest.sourceProfileId,
    sourceProfileName: manifest.sourceProfileName,
    fileCount: manifest.files.length,
    totalBytes,
    stats: manifest.stats,
    redactedSecrets: manifest.redactedSecrets,
    excluded: manifest.excluded
  }
}

export function validateManifestVersions(manifest: BackupManifest): void {
  if (manifest.formatVersion > BACKUP_FORMAT_VERSION) {
    throw new BackupRestoreError('format-too-new', `v${manifest.formatVersion}`)
  }
  if (manifest.schemaVersion > SCHEMA_VERSION) {
    throw new BackupRestoreError(
      'schema-too-new',
      `schema ${manifest.schemaVersion} > ${SCHEMA_VERSION}`
    )
  }
  if (manifest.profileStateSchemaVersion > PROFILE_STATE_DATABASE_SCHEMA_VERSION) {
    throw new BackupRestoreError(
      'schema-too-new',
      `profile schema ${manifest.profileStateSchemaVersion} > ${PROFILE_STATE_DATABASE_SCHEMA_VERSION}`
    )
  }
  if (Number.isNaN(Date.parse(manifest.createdAt))) {
    throw new BackupRestoreError('invalid-manifest', 'createdAt')
  }
}

export function validateManifestFiles(manifest: BackupManifest): Map<string, BackupFileEntry> {
  const expected = new Map<string, BackupFileEntry>()
  for (const file of manifest.files) {
    validateArchiveEntryPath(file.path)
    if (file.path === BACKUP_MANIFEST_ENTRY || !file.path.startsWith('payload/')) {
      throw new BackupRestoreError('invalid-manifest', file.path)
    }
    if (!isAllowedArchivePayloadEntry(file.path)) {
      throw new BackupRestoreError('disallowed-entry', file.path)
    }
    if (expected.has(file.path)) {
      throw new BackupRestoreError('invalid-manifest', `duplicate ${file.path}`)
    }
    expected.set(file.path, file)
  }
  return expected
}

function isAllowedArchivePayloadEntry(path: string): boolean {
  try {
    assertAllowedBackupPayloadPath(path)
    return true
  } catch {
    return false
  }
}
