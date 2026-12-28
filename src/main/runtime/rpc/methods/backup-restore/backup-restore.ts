import { defineMethod } from '../../core'
import {
  BackupRestorePathParamsSchema,
  BackupRestoreRestoreParamsSchema,
  type BackupExportResult,
  type BackupInspectResult,
  type BackupRestorePrepareResult,
  type BackupRestoreStatus
} from '../../../../../shared/backup-restore/backup-restore-contract'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  backupEnvironment,
  chooseBackupPath,
  chooseExportPath,
  ensureBackupExtension
} from '../../../../backup-restore/backup-restore-dialogs'
import { getBackupRestoreStatus } from '../../../../backup-restore/backup-restore-state'
import {
  exportBackup,
  inspectBackupArchive,
  prepareBackupRestore
} from '../../../../backup-restore/backup-restore-service'

export const BACKUP_RESTORE_METHODS = [
  defineMethod({
    name: 'backupRestore.status',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (): Promise<BackupRestoreStatus> =>
      getBackupRestoreStatus({ userDataPath: getProfileUserDataPath() })
  }),
  defineMethod({
    name: 'backupRestore.export',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'settings-write',
    share: 'not-shared',
    params: BackupRestorePathParamsSchema,
    handler: async (params): Promise<BackupExportResult> => {
      const environment = backupEnvironment()
      const backupPath = params.path
        ? ensureBackupExtension(params.path)
        : await chooseExportPath(environment)
      if (!backupPath) {
        return { canceled: true }
      }
      const result = await exportBackup({
        ...environment,
        backupPath
      })
      return { canceled: false, ...result }
    }
  }),
  defineMethod({
    name: 'backupRestore.inspect',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'settings-write',
    share: 'not-shared',
    params: BackupRestorePathParamsSchema,
    handler: async (params): Promise<BackupInspectResult> => {
      const backupPath = params.path ?? (await chooseBackupPath())
      if (!backupPath) {
        return { canceled: true }
      }
      const result = await inspectBackupArchive({ backupPath })
      return { canceled: false, ...result }
    }
  }),
  defineMethod({
    name: 'backupRestore.restore',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'settings-write',
    share: 'not-shared',
    params: BackupRestoreRestoreParamsSchema,
    handler: async (params): Promise<BackupRestorePrepareResult> => {
      const environment = backupEnvironment()
      return prepareBackupRestore({ ...environment, backupPath: params.backupPath })
    }
  })
]
