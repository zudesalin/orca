import { join } from 'node:path'
import type {
  BackupPendingRestore,
  BackupRestoreApplyOutcome,
  BackupRestoreResultRecord
} from '../../shared/backup-restore/backup-restore-contract'
import type { BackupRestorePaths } from './backup-restore-paths'
import { readRestoreResult, writeRestoreResult } from './backup-restore-state'
import { cleanupOperation, runRollback } from './backup-restore-rollback'

export function recoverInterruptedApply(params: {
  paths: BackupRestorePaths
  marker: BackupPendingRestore
  userDataPath: string
  botsRootPath: string
  now: () => number
}): BackupRestoreApplyOutcome {
  const { paths, marker, userDataPath, botsRootPath, now } = params
  const operationDirectory = join(paths.operationsRoot, marker.operationId)
  const rollbackDirectory = join(operationDirectory, 'rollback')
  const journalPath = join(operationDirectory, 'rollback-journal.json')
  const rollback = runRollback({
    journalPath,
    rollbackDirectory,
    operationId: marker.operationId,
    allowedRoots: [userDataPath, botsRootPath]
  })
  if (rollback.ok) {
    const error = 'Orca was interrupted while restoring a backup. The previous data was restored.'
    try {
      const record: BackupRestoreResultRecord = {
        status: 'rolled-back',
        completedAt: now(),
        backupPath: marker.backupPath,
        safetyBackupPath: marker.safetyBackupPath,
        summary: marker.summary,
        error
      }
      writeRestoreResult(paths, record)
    } catch {
      // The data is already back in place.
    }
    cleanupOperation(paths, marker.operationId)
    return {
      status: 'rolled-back',
      backupPath: marker.backupPath,
      safetyBackupPath: marker.safetyBackupPath,
      error
    }
  }
  const error = `Orca was interrupted while restoring a backup and rollback failed. ${rollback.error}`
  try {
    writeRestoreResult(paths, {
      status: 'rollback-failed',
      completedAt: now(),
      backupPath: marker.backupPath,
      safetyBackupPath: marker.safetyBackupPath,
      summary: marker.summary,
      error
    })
  } catch {
    // Keep the pending marker so the next startup retries the rollback.
  }
  return {
    status: 'rollback-failed',
    backupPath: marker.backupPath,
    safetyBackupPath: marker.safetyBackupPath,
    error
  }
}

export function finalizeApplied(
  paths: BackupRestorePaths,
  marker: BackupPendingRestore,
  now: () => number
): void {
  try {
    const existing = readRestoreResult(paths)
    if (!existing || existing.status !== 'applied') {
      writeRestoreResult(paths, {
        status: 'applied',
        completedAt: now(),
        backupPath: marker.backupPath,
        safetyBackupPath: marker.safetyBackupPath,
        summary: marker.summary,
        signInRequired: true
      })
    }
  } catch {
    // Result metadata is best effort after a committed restore.
  }
  cleanupOperation(paths, marker.operationId)
}
