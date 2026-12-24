import type { BackupRestoreErrorCode } from '../../shared/backup-restore/backup-restore-contract'
import { translateBackupRestore } from './backup-restore-port'

type ErrorMessage = {
  key: string
  fallback: string
}

const ERROR_MESSAGES: Record<BackupRestoreErrorCode, ErrorMessage> = {
  'invalid-backup-path': {
    key: 'settings.general.backupRestore.error.invalidBackupPath',
    fallback: 'Choose a valid backup file path.'
  },
  'not-found': {
    key: 'settings.general.backupRestore.error.notFound',
    fallback: 'The backup file could not be found.'
  },
  'not-a-zip': {
    key: 'settings.general.backupRestore.error.notAZip',
    fallback: 'The selected file is not a valid Orca backup archive.'
  },
  'corrupt-archive': {
    key: 'settings.general.backupRestore.error.corruptArchive',
    fallback: 'The backup archive is damaged or incomplete.'
  },
  'missing-manifest': {
    key: 'settings.general.backupRestore.error.missingManifest',
    fallback: 'The backup archive does not contain a manifest.'
  },
  'invalid-manifest': {
    key: 'settings.general.backupRestore.error.invalidManifest',
    fallback: 'The backup manifest is invalid or unsupported.'
  },
  'format-too-new': {
    key: 'settings.general.backupRestore.error.formatTooNew',
    fallback: 'This backup was created by a newer version of Orca and cannot be restored here.'
  },
  'schema-too-new': {
    key: 'settings.general.backupRestore.error.schemaTooNew',
    fallback:
      'This backup contains newer Orca data than this version supports. Update Orca and try again.'
  },
  'unsafe-path': {
    key: 'settings.general.backupRestore.error.unsafePath',
    fallback: 'The backup archive contains an unsafe file path and was rejected.'
  },
  'disallowed-entry': {
    key: 'settings.general.backupRestore.error.disallowedEntry',
    fallback: 'The backup archive contains a file that is not allowed in an Orca backup.'
  },
  'manifest-mismatch': {
    key: 'settings.general.backupRestore.error.manifestMismatch',
    fallback: 'The backup contents do not match its manifest.'
  },
  'size-mismatch': {
    key: 'settings.general.backupRestore.error.sizeMismatch',
    fallback: 'A file in the backup has an unexpected size.'
  },
  'checksum-mismatch': {
    key: 'settings.general.backupRestore.error.checksumMismatch',
    fallback: 'A file in the backup failed its SHA-256 integrity check.'
  },
  'corrupt-database': {
    key: 'settings.general.backupRestore.error.corruptDatabase',
    fallback: 'A database in the backup is damaged or cannot be restored.'
  },
  'profile-state-invalid': {
    key: 'settings.general.backupRestore.error.profileStateInvalid',
    fallback: 'The profile database in the backup is not valid Orca profile data.'
  },
  'backup-failed': {
    key: 'settings.general.backupRestore.error.backupFailed',
    fallback: 'The backup could not be exported.'
  },
  'safety-backup-failed': {
    key: 'settings.general.backupRestore.error.safetyBackupFailed',
    fallback: 'The current data could not be backed up before restoring. Nothing was changed.'
  },
  'restore-failed': {
    key: 'settings.general.backupRestore.error.restoreFailed',
    fallback: 'The restore could not be prepared.'
  },
  busy: {
    key: 'settings.general.backupRestore.error.busy',
    fallback: 'Another backup or restore operation is already running.'
  },
  'restore-already-pending': {
    key: 'settings.general.backupRestore.error.restoreAlreadyPending',
    fallback: 'A restore is already waiting for Orca to restart.'
  }
}

export class BackupRestoreError extends Error {
  readonly code: BackupRestoreErrorCode

  constructor(code: BackupRestoreErrorCode, detail?: string) {
    const entry = ERROR_MESSAGES[code]
    const base = translateBackupRestore(entry.key, entry.fallback)
    super(detail ? `${base} ${detail}` : base)
    this.name = 'BackupRestoreError'
    this.code = code
  }
}

export function isBackupRestoreError(
  error: unknown,
  code?: BackupRestoreErrorCode
): error is BackupRestoreError {
  return error instanceof BackupRestoreError && (code === undefined || error.code === code)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
