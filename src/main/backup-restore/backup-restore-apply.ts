import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BackupPendingRestore,
  BackupRestoreApplyOutcome
} from '../../shared/backup-restore/backup-restore-contract'
import { errorMessage } from './backup-restore-errors'
import {
  getBackupRestorePaths,
  resolveActiveProfile,
  resolveBotsRootPath,
  type BackupRestorePaths
} from './backup-restore-paths'
import {
  readPendingMarker,
  writeJsonFileAtomicSync,
  writePendingMarker,
  writeRestoreResult
} from './backup-restore-state'
import { entryExists, moveEntrySync, safeRollbackName } from './backup-restore-fs'
import {
  buildIncrementalRestorePlan,
  validateStagedPayload,
  type PlannedOp
} from './backup-restore-plan'
import { cleanupOperation, runRollback, type RollbackJournal } from './backup-restore-rollback'
import { finalizeApplied, recoverInterruptedApply } from './backup-restore-recovery'

export type ApplyPendingBackupRestoreOptions = {
  userDataPath: string
  botsRootPath?: string
  now?: () => number
  beforeCommit?: () => void
}

function applyPrepared(params: {
  paths: BackupRestorePaths
  marker: BackupPendingRestore
  userDataPath: string
  botsRootPath: string
  now: () => number
  beforeCommit?: () => void
}): BackupRestoreApplyOutcome {
  const { paths, marker, userDataPath, botsRootPath, now } = params
  const operationDirectory = join(paths.operationsRoot, marker.operationId)
  const stagingDirectory = join(operationDirectory, 'staging')
  const mergedDirectory = join(operationDirectory, 'merged')
  const rollbackDirectory = join(operationDirectory, 'rollback')
  const journalPath = join(operationDirectory, 'rollback-journal.json')
  const recordRolledBack = (error: string): BackupRestoreApplyOutcome => {
    try {
      writeRestoreResult(paths, {
        status: 'rolled-back',
        completedAt: now(),
        backupPath: marker.backupPath,
        safetyBackupPath: marker.safetyBackupPath,
        summary: marker.summary,
        error
      })
    } catch {
      // The result marker is informational; data was not changed.
    }
    cleanupOperation(paths, marker.operationId)
    return {
      status: 'rolled-back',
      backupPath: marker.backupPath,
      safetyBackupPath: marker.safetyBackupPath,
      error
    }
  }
  const recordRollbackFailed = (error: string): BackupRestoreApplyOutcome => {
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

  if (!entryExists(join(stagingDirectory, 'payload'))) {
    return recordRolledBack('The prepared restore data is no longer available.')
  }

  const profile = resolveActiveProfile(userDataPath)
  try {
    validateStagedPayload(stagingDirectory, profile)
  } catch (error) {
    return recordRolledBack(errorMessage(error))
  }

  let ops: PlannedOp[]
  try {
    ops = buildIncrementalRestorePlan({
      userDataPath,
      botsRootPath,
      stagingDirectory,
      mergedDirectory,
      profile
    })
  } catch (error) {
    return recordRolledBack(errorMessage(error))
  }

  const journal: RollbackJournal = {
    schemaVersion: 1,
    operationId: marker.operationId,
    ops: []
  }
  try {
    mkdirSync(rollbackDirectory, { recursive: true })
    writeJsonFileAtomicSync(journalPath, journal)
    writePendingMarker(paths, { ...marker, phase: 'applying' })
  } catch (error) {
    return recordRolledBack(errorMessage(error))
  }

  try {
    let moveIndex = 0
    for (const op of ops) {
      if (op.kind === 'move-out') {
        const rollbackPath = join(
          rollbackDirectory,
          `${String(moveIndex).padStart(5, '0')}-${safeRollbackName(op.target)}`
        )
        moveIndex += 1
        journal.ops.push({ kind: 'move-out', target: op.target, rollbackPath })
        writeJsonFileAtomicSync(journalPath, journal)
        moveEntrySync(op.target, rollbackPath)
      } else {
        journal.ops.push({ kind: 'place', target: op.target })
        writeJsonFileAtomicSync(journalPath, journal)
        moveEntrySync(op.source, op.target)
      }
    }
    params.beforeCommit?.()
    writePendingMarker(paths, { ...marker, phase: 'applied' })
    writeRestoreResult(paths, {
      status: 'applied',
      completedAt: now(),
      backupPath: marker.backupPath,
      safetyBackupPath: marker.safetyBackupPath,
      summary: marker.summary,
      signInRequired: true
    })
    cleanupOperation(paths, marker.operationId)
    return {
      status: 'applied',
      backupPath: marker.backupPath,
      safetyBackupPath: marker.safetyBackupPath,
      summary: marker.summary,
      signInRequired: true
    }
  } catch (error) {
    const applyError = errorMessage(error)
    const rollback = runRollback({
      journalPath,
      rollbackDirectory,
      operationId: marker.operationId,
      allowedRoots: [userDataPath, botsRootPath]
    })
    if (rollback.ok) {
      return recordRolledBack(applyError)
    }
    return recordRollbackFailed(`${applyError}; ${rollback.error}`)
  }
}

/**
 * Synchronous startup hook: finishes or rolls back a prepared restore before any database opens.
 */
export function applyPendingBackupRestoreIfNeeded(
  options: ApplyPendingBackupRestoreOptions
): BackupRestoreApplyOutcome | null {
  const userDataPath = options.userDataPath
  const botsRootPath = options.botsRootPath ?? resolveBotsRootPath(userDataPath)
  const now = options.now ?? Date.now
  const paths = getBackupRestorePaths(userDataPath)
  if (!existsSync(paths.pendingFile)) {
    return null
  }
  const marker = readPendingMarker(paths)
  if (!marker) {
    try {
      rmSync(paths.pendingFile, { force: true })
    } catch {
      // An unreadable pending marker cannot be resumed.
    }
    return { status: 'cleanup' }
  }
  if (marker.phase === 'applied') {
    finalizeApplied(paths, marker, now)
    return { status: 'cleanup' }
  }
  if (marker.phase === 'applying') {
    return recoverInterruptedApply({
      paths,
      marker,
      userDataPath,
      botsRootPath,
      now
    })
  }
  return applyPrepared({
    paths,
    marker,
    userDataPath,
    botsRootPath,
    now,
    beforeCommit: options.beforeCommit
  })
}
