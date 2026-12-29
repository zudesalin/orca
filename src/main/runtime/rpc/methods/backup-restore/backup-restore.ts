import { defineMethod } from '../../core'
import {
  BackupRelocatePathParamsSchema,
  BackupRestorePathParamsSchema,
  BackupRestoreRestoreParamsSchema,
  type BackupExportResult,
  type BackupInspectResult,
  type BackupMissingPathsResult,
  type BackupRelocatePathResult,
  type BackupRestorePrepareResult,
  type BackupRestoreStatus
} from '../../../../../shared/backup-restore/backup-restore-contract'
import type { AutoBackupStatus } from '../../../../../shared/backup-restore/auto-backup-contract'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import {
  backupEnvironment,
  chooseBackupPath,
  chooseExportPath,
  ensureBackupExtension
} from '../../../../backup-restore/backup-restore-dialogs'
import { getBackupRestoreStatus } from '../../../../backup-restore/backup-restore-state'
import { BackupRestoreError } from '../../../../backup-restore/backup-restore-errors'
import { getAutoBackupStatus, runAutoBackup } from '../../../../backup-restore/auto-backup-service'
import {
  detectMissingLocalPaths,
  relocateBackupMissingPath
} from '../../../../backup-restore/backup-restore-path-relocation'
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
  }),
  defineMethod({
    name: 'backupRestore.missingPaths',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (): Promise<BackupMissingPathsResult> => ({
      entries: detectMissingLocalPaths({ userDataPath: getProfileUserDataPath() })
    })
  }),
  defineMethod({
    name: 'backupRestore.relocatePath',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: BackupRelocatePathParamsSchema,
    handler: async (params, context): Promise<BackupRelocatePathResult> =>
      relocateBackupMissingPath(context.runtime, params)
  }),
  defineMethod({
    name: 'backupRestore.autoBackupStatus',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, context): Promise<AutoBackupStatus> =>
      getAutoBackupStatus({
        userDataPath: getProfileUserDataPath(),
        settings: context.runtime.parts.host.requireStore().getSettings()
      })
  }),
  defineMethod({
    name: 'backupRestore.runAutoBackup',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: async (_params, context): Promise<AutoBackupStatus> => {
      const environment = backupEnvironment()
      const result = await runAutoBackup({ environment, trigger: 'manual' })
      if (result.status === 'skipped') {
        throw new BackupRestoreError('busy')
      }
      if (result.status === 'failed') {
        throw new BackupRestoreError('backup-failed', result.error)
      }
      return getAutoBackupStatus({
        userDataPath: environment.userDataPath,
        settings: context.runtime.parts.host.requireStore().getSettings()
      })
    }
  })
]
