import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BACKUP_FILE_EXTENSION,
  BACKUP_KEEP_PRE_RESTORE_BACKUPS,
  type BackupPendingRestore,
  type BackupRestorePrepareResult,
  type BackupSummary
} from '../../shared/backup-restore/backup-restore-contract'
import {
  BACKUP_PROFILE_DATA_FILE,
  BACKUP_PROFILE_DATABASE_FILE,
  BACKUP_ROOT_DATABASE_FILES
} from './backup-archive-paths'
import { readAndValidateBackupArchive } from './backup-archive'
import { BackupRestoreError, errorMessage } from './backup-restore-errors'
import {
  BACKUP_PRE_RESTORE_PREFIX,
  getBackupRestorePaths,
  resolveActiveProfile,
  type BackupRestoreEnvironment,
  type BackupRestorePaths
} from './backup-restore-paths'
import {
  beginBackupRestoreOperation,
  readPendingMarker,
  writeExportRecord,
  writePendingMarker
} from './backup-restore-state'
import {
  quickCheckSqlite,
  removeSqliteSidecars,
  sanitizeLegacyProfileState,
  sanitizeProfileStateSnapshot
} from './backup-sqlite'
import {
  cleanupExportError,
  compactTimestamp,
  normalizeBackupPath,
  writeBackupExportInternal,
  type BackupExportParams
} from './backup-restore-export'

export type { BackupExportParams } from './backup-restore-export'

export async function exportBackup(params: BackupExportParams): Promise<{
  backupPath: string
  summary: BackupSummary
  sizeBytes: number
}> {
  const backupPath = normalizeBackupPath(params.backupPath)
  const release = beginBackupRestoreOperation('export')
  try {
    const result = await writeBackupExportInternal(params, backupPath)
    if (params.recordStatus !== false) {
      try {
        writeExportRecord(getBackupRestorePaths(params.userDataPath), {
          backupPath: result.backupPath,
          completedAt: params.now(),
          sizeBytes: result.sizeBytes,
          fileCount: result.summary.fileCount
        })
      } catch {
        // A read-only status file must not fail a completed export.
      }
    }
    return result
  } catch (error) {
    throw cleanupExportError(error)
  } finally {
    release()
  }
}

export async function inspectBackupArchive(params: {
  backupPath: string
}): Promise<{ backupPath: string; summary: BackupSummary }> {
  const backupPath = normalizeBackupPath(params.backupPath)
  const { summary } = await readAndValidateBackupArchive({ backupPath })
  return { backupPath, summary }
}

function retirePriorPending(paths: BackupRestorePaths): void {
  if (!existsSync(paths.pendingFile)) {
    return
  }
  const marker = readPendingMarker(paths)
  if (marker && marker.phase !== 'applied') {
    throw new BackupRestoreError('restore-already-pending')
  }
  if (marker) {
    rmSync(join(paths.operationsRoot, marker.operationId), { recursive: true, force: true })
  }
  rmSync(paths.pendingFile, { force: true })
}

function prunePreRestoreBackups(paths: BackupRestorePaths): void {
  if (!existsSync(paths.preRestoreBackupsRoot)) {
    return
  }
  let names: string[]
  try {
    names = readdirSync(paths.preRestoreBackupsRoot)
  } catch {
    return
  }
  const backups = names
    .filter(
      (name) => name.startsWith(BACKUP_PRE_RESTORE_PREFIX) && name.endsWith(BACKUP_FILE_EXTENSION)
    )
    .sort()
    .toReversed()
  for (const name of backups.slice(BACKUP_KEEP_PRE_RESTORE_BACKUPS)) {
    try {
      rmSync(join(paths.preRestoreBackupsRoot, name), { force: true })
    } catch {
      // Pruning old safety backups is best effort.
    }
  }
}

export async function prepareBackupRestore(
  params: BackupRestoreEnvironment & { backupPath: string }
): Promise<BackupRestorePrepareResult> {
  const backupPath = normalizeBackupPath(params.backupPath)
  const release = beginBackupRestoreOperation('restore')
  const paths = getBackupRestorePaths(params.userDataPath)
  let operationDir: string | null = null
  let pendingWritten = false
  try {
    retirePriorPending(paths)
    const operationId = randomUUID()
    operationDir = join(paths.operationsRoot, operationId)
    const stagingDir = join(operationDir, 'staging')
    mkdirSync(stagingDir, { recursive: true })
    const { summary } = await readAndValidateBackupArchive({
      backupPath,
      extractDirectory: stagingDir
    })
    const payloadDirectory = join(stagingDir, 'payload')
    const profile = resolveActiveProfile(params.userDataPath)

    const stagedProfileDatabase = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATABASE_FILE)
    if (existsSync(stagedProfileDatabase)) {
      try {
        sanitizeProfileStateSnapshot(stagedProfileDatabase, {
          destinationProfileId: profile.profileId
        })
      } catch (error) {
        if (error instanceof BackupRestoreError) {
          throw error
        }
        throw new BackupRestoreError('profile-state-invalid')
      }
      removeSqliteSidecars(stagedProfileDatabase)
    }

    const stagedLegacyData = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATA_FILE)
    if (existsSync(stagedLegacyData)) {
      let sanitizedValue: unknown
      try {
        sanitizedValue = sanitizeLegacyProfileState(
          JSON.parse(readFileSync(stagedLegacyData, 'utf-8'))
        ).value
      } catch (error) {
        throw new BackupRestoreError(
          'restore-failed',
          `${BACKUP_PROFILE_DATA_FILE}: ${errorMessage(error)}`
        )
      }
      writeFileSync(stagedLegacyData, `${JSON.stringify(sanitizedValue, null, 2)}\n`, 'utf-8')
    }

    for (const databaseFile of BACKUP_ROOT_DATABASE_FILES) {
      const stagedDatabase = join(payloadDirectory, 'data', databaseFile)
      if (!existsSync(stagedDatabase)) {
        continue
      }
      if (!quickCheckSqlite(stagedDatabase)) {
        throw new BackupRestoreError('corrupt-database', databaseFile)
      }
      removeSqliteSidecars(stagedDatabase)
    }

    const safetyBackupPath = join(
      paths.preRestoreBackupsRoot,
      `${BACKUP_PRE_RESTORE_PREFIX}${compactTimestamp(params.now())}-${randomUUID().slice(0, 8)}${BACKUP_FILE_EXTENSION}`
    )
    try {
      await writeBackupExportInternal(params, safetyBackupPath)
    } catch (error) {
      throw new BackupRestoreError('safety-backup-failed', errorMessage(error))
    }
    prunePreRestoreBackups(paths)

    mkdirSync(paths.root, { recursive: true })
    const marker: BackupPendingRestore = {
      schemaVersion: 1,
      operationId,
      phase: 'prepared',
      preparedAt: params.now(),
      backupPath,
      safetyBackupPath,
      destinationProfileId: profile.profileId,
      summary
    }
    writePendingMarker(paths, marker)
    pendingWritten = true
    rmSync(paths.resultFile, { force: true })
    return {
      status: 'prepared',
      restartRequired: true,
      backupPath,
      safetyBackupPath,
      summary
    }
  } catch (error) {
    if (!pendingWritten && operationDir) {
      try {
        rmSync(operationDir, { recursive: true, force: true })
      } catch {
        // Staging cleanup is best effort.
      }
    }
    if (error instanceof BackupRestoreError) {
      throw error
    }
    throw new BackupRestoreError('restore-failed', errorMessage(error))
  } finally {
    release()
  }
}
