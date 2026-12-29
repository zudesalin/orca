import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import {
  openProfileStateDatabase,
  openWritableProfileStateDatabase
} from '../persistence/profile-state/database/profile-state-database'
import { readProfileStateParsedSnapshot } from '../persistence/profile-state/documents/profile-state-documents'
import { writeProfileStateDomains } from '../persistence/profile-state/documents/profile-state-domain-writes'
import type SyncDatabase from '../sqlite/sync-database'
import { isPlainObject, removeSqliteSidecars } from './backup-sqlite'
import {
  createBackupMergeStats,
  mergeBackupStateDomains,
  type BackupMergeStats
} from './backup-restore-merge-state'

export function copyDatabaseWithValidSidecars(sourcePath: string, targetPath: string): void {
  mkdirSync(dirname(targetPath), { recursive: true })
  removeSqliteSidecars(targetPath)
  copyFileSync(sourcePath, targetPath)
  for (const suffix of ['-wal', '-shm']) {
    const sourceSidecar = `${sourcePath}${suffix}`
    if (existsSync(sourceSidecar)) {
      try {
        copyFileSync(sourceSidecar, `${targetPath}${suffix}`)
      } catch {
        // Missing shm is recreated by SQLite when the wal is present.
      }
    }
  }
}

export function checkpointBestEffort(db: SyncDatabase): void {
  try {
    db.pragma('wal_checkpoint(TRUNCATE)')
  } catch {
    // Non-WAL databases and read-only connections have nothing to checkpoint.
  }
}

export function resetTargetToSource(sourcePath: string, targetPath: string): void {
  rmSync(targetPath, { force: true })
  removeSqliteSidecars(targetPath)
  copyFileSync(sourcePath, targetPath)
}

function openLiveCopy(
  dbPath: string,
  profileId: string
): ReturnType<typeof openWritableProfileStateDatabase> {
  try {
    return openWritableProfileStateDatabase(dbPath, profileId)
  } catch {
    // Stale or garbage sidecar files from a previous crash must not block the merge.
    removeSqliteSidecars(dbPath)
    return openWritableProfileStateDatabase(dbPath, profileId)
  }
}

/** Read parsed domains from a backup profile-state database copy, migrating older schemas in the copy only. */
export function readProfileStateFromDatabaseFile(
  databasePath: string,
  profileId: string,
  workDirectory: string,
  label = 'backup-profile-state'
): Record<string, unknown> {
  const copyPath = `${workDirectory}/${label}.db`
  mkdirSync(dirname(copyPath), { recursive: true })
  rmSync(copyPath, { force: true })
  removeSqliteSidecars(copyPath)
  copyFileSync(databasePath, copyPath)
  try {
    const opened = openProfileStateDatabase(copyPath, profileId)
    try {
      return readProfileStateParsedSnapshot(opened.db).state
    } finally {
      opened.db.close()
    }
  } finally {
    removeSqliteSidecars(copyPath)
    rmSync(copyPath, { force: true })
  }
}

export function mergeProfileStateDatabaseFile(params: {
  liveDatabasePath: string
  backupDatabasePath?: string
  backupState?: Record<string, unknown>
  outputDatabasePath: string
  workDirectory: string
  profileId: string
}): { stats: BackupMergeStats; changedDomains: string[] } {
  const {
    liveDatabasePath,
    backupDatabasePath,
    backupState,
    outputDatabasePath,
    workDirectory,
    profileId
  } = params
  if (!existsSync(liveDatabasePath)) {
    throw new Error(`Live profile state database is missing: ${liveDatabasePath}`)
  }
  mkdirSync(dirname(outputDatabasePath), { recursive: true })
  copyDatabaseWithValidSidecars(liveDatabasePath, outputDatabasePath)
  let backupDomains: Record<string, unknown>
  if (backupState) {
    backupDomains = backupState
  } else if (backupDatabasePath && existsSync(backupDatabasePath)) {
    backupDomains = readProfileStateFromDatabaseFile(backupDatabasePath, profileId, workDirectory)
  } else {
    throw new Error('Profile state backup source is missing')
  }
  const stats = createBackupMergeStats()
  let opened: ReturnType<typeof openWritableProfileStateDatabase>
  try {
    opened = openLiveCopy(outputDatabasePath, profileId)
  } catch (error) {
    resetTargetToSource(liveDatabasePath, outputDatabasePath)
    opened = openWritableProfileStateDatabase(outputDatabasePath, profileId)
    if (!opened) {
      throw error
    }
  }
  try {
    const live = readProfileStateParsedSnapshot(opened.db)
    const merged = mergeBackupStateDomains(live.state, backupDomains, stats)
    if (merged.changedDomains.length > 0) {
      writeProfileStateDomains(opened.db, {
        expectedRevision: live.revision,
        replacements: merged.changedDomains.map((domain) => ({
          domain,
          payload: JSON.stringify(merged.state[domain])
        }))
      })
    }
    checkpointBestEffort(opened.db as unknown as SyncDatabase)
    return { stats: merged.stats, changedDomains: merged.changedDomains }
  } finally {
    opened.db.close()
    removeSqliteSidecars(outputDatabasePath)
  }
}

export function mergeLegacyProfileJsonFile(params: {
  liveLegacyJsonPath?: string
  backupState: Record<string, unknown>
  outputJsonPath: string
  stats?: BackupMergeStats
}): { stats: BackupMergeStats; changedDomains: string[] } {
  const { liveLegacyJsonPath, backupState, outputJsonPath } = params
  let liveState: Record<string, unknown> = {}
  if (liveLegacyJsonPath && existsSync(liveLegacyJsonPath)) {
    const parsed: unknown = JSON.parse(readFileSync(liveLegacyJsonPath, 'utf-8'))
    if (!isPlainObject(parsed)) {
      throw new Error('Local profile JSON is invalid')
    }
    liveState = parsed
  }
  const stats = params.stats ?? createBackupMergeStats()
  const merged = mergeBackupStateDomains(liveState, backupState, stats)
  mkdirSync(dirname(outputJsonPath), { recursive: true })
  writeFileSync(outputJsonPath, `${JSON.stringify(merged.state, null, 2)}\n`, 'utf-8')
  return { stats: merged.stats, changedDomains: merged.changedDomains }
}
