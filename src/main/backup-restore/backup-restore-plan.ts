import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BACKUP_DATA_DIRECTORIES,
  BACKUP_PROFILE_DATA_FILE,
  BACKUP_PROFILE_DATABASE_FILE,
  BACKUP_ROOT_DATABASE_FILES,
  BOT_HOME_ALLOWLIST_FILES,
  BOT_MEMORY_DIRECTORY_NAME,
  isAllowedBotHomeRelativePath,
  isSafeArchiveSegment
} from './backup-archive-paths'
import { BackupRestoreError } from './backup-restore-errors'
import type { ActiveProfileLocation } from './backup-restore-paths'
import {
  quickCheckSqlite,
  removeSqliteSidecars,
  sanitizeLegacyProfileState,
  sanitizeProfileStateSnapshot
} from './backup-sqlite'
import {
  entryExists,
  isDirectoryEntry,
  isWithinRoot,
  listDirectoryNames
} from './backup-restore-fs'
import {
  createBackupMergeStats,
  readLegacyStateFile,
  type BackupMergeStats
} from './backup-restore-merge-state'
import {
  mergeLegacyProfileJsonFile,
  mergeProfileStateDatabaseFile,
  readProfileStateFromDatabaseFile
} from './backup-restore-merge-profile'
import { mergeSqliteDatabaseFile } from './backup-restore-merge-sqlite'

const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const
const MAX_PAYLOAD_DEPTH = 32

export type PlannedOp =
  | { kind: 'move-out'; target: string }
  | { kind: 'place'; source: string; target: string }

type PayloadFile = { relative: readonly string[]; sourcePath: string }

function listPayloadFiles(root: string, prefix: readonly string[] = []): PayloadFile[] {
  if (prefix.length > MAX_PAYLOAD_DEPTH) {
    return []
  }
  const files: PayloadFile[] = []
  for (const name of readdirSync(root).sort()) {
    if (!isSafeArchiveSegment(name)) {
      continue
    }
    const absolute = join(root, name)
    let stats
    try {
      stats = lstatSync(absolute)
    } catch {
      continue
    }
    if (stats.isSymbolicLink()) {
      continue
    }
    const relative = [...prefix, name]
    if (stats.isDirectory()) {
      files.push(...listPayloadFiles(absolute, relative))
    } else if (stats.isFile()) {
      files.push({ relative, sourcePath: absolute })
    }
  }
  return files
}

/**
 * Builds incremental restore operations: backup data is merged into local copies and only
 * missing entries are added, so data created or updated locally after the backup survives.
 */
export function buildIncrementalRestorePlan(params: {
  userDataPath: string
  botsRootPath: string
  stagingDirectory: string
  mergedDirectory: string
  profile: ActiveProfileLocation
  stats?: BackupMergeStats
}): PlannedOp[] {
  const { userDataPath, botsRootPath, stagingDirectory, mergedDirectory, profile } = params
  const payloadDirectory = join(stagingDirectory, 'payload')
  const stats = params.stats ?? createBackupMergeStats()
  const ops: PlannedOp[] = []
  rmSync(mergedDirectory, { recursive: true, force: true })
  mkdirSync(mergedDirectory, { recursive: true })

  const moveOutIfExists = (target: string): void => {
    if (entryExists(target)) {
      ops.push({ kind: 'move-out', target })
    }
  }
  const replaceWith = (source: string, target: string): void => {
    if (!entryExists(source)) {
      return
    }
    moveOutIfExists(target)
    ops.push({ kind: 'place', source, target })
  }
  const addMissing = (source: string, target: string): void => {
    if (!entryExists(source) || entryExists(target)) {
      return
    }
    ops.push({ kind: 'place', source, target })
  }
  const moveOutSidecars = (databasePath: string): void => {
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
      moveOutIfExists(`${databasePath}${suffix}`)
    }
  }

  // Root SQLite databases: merge backup rows into a copy of the local database by primary key.
  for (const databaseFile of BACKUP_ROOT_DATABASE_FILES) {
    const stagedDatabase = join(payloadDirectory, 'data', databaseFile)
    if (!entryExists(stagedDatabase)) {
      continue
    }
    const target = join(userDataPath, databaseFile)
    moveOutSidecars(target)
    if (entryExists(target)) {
      const mergedPath = join(mergedDirectory, 'data', databaseFile)
      mergeSqliteDatabaseFile({
        liveDatabasePath: target,
        backupDatabasePath: stagedDatabase,
        outputDatabasePath: mergedPath,
        stats
      })
      replaceWith(mergedPath, target)
    } else {
      ops.push({ kind: 'place', source: stagedDatabase, target })
    }
  }

  // Profile state: merge domains into the local authoritative store, keeping local legacy mirrors.
  const stagedProfileDatabase = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATABASE_FILE)
  const stagedLegacyData = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATA_FILE)
  const hasBackupProfileDatabase = entryExists(stagedProfileDatabase)
  const hasBackupLegacyData = entryExists(stagedLegacyData)
  const hasLocalProfileDatabase = entryExists(profile.databaseFile)
  const hasLocalLegacyData = entryExists(profile.dataFile)
  const profileWorkDirectory = join(mergedDirectory, 'profile-work')

  if (hasLocalProfileDatabase) {
    if (hasBackupProfileDatabase || hasBackupLegacyData) {
      mkdirSync(profileWorkDirectory, { recursive: true })
      let backupState: Record<string, unknown> | undefined
      if (!hasBackupProfileDatabase && hasBackupLegacyData) {
        backupState = readLegacyStateFile(stagedLegacyData)
      }
      const mergedProfileDatabase = join(mergedDirectory, 'profile', BACKUP_PROFILE_DATABASE_FILE)
      mergeProfileStateDatabaseFile({
        liveDatabasePath: profile.databaseFile,
        backupDatabasePath: hasBackupProfileDatabase ? stagedProfileDatabase : undefined,
        backupState,
        outputDatabasePath: mergedProfileDatabase,
        workDirectory: profileWorkDirectory,
        profileId: profile.profileId
      })
      moveOutSidecars(profile.databaseFile)
      replaceWith(mergedProfileDatabase, profile.databaseFile)
      rmSync(profileWorkDirectory, { recursive: true, force: true })
    }
    // Local legacy JSON stays untouched so it keeps matching the accepted mirror hash.
  } else if (hasLocalLegacyData) {
    if (hasBackupProfileDatabase || hasBackupLegacyData) {
      mkdirSync(profileWorkDirectory, { recursive: true })
      const backupState = hasBackupProfileDatabase
        ? readProfileStateFromDatabaseFile(
            stagedProfileDatabase,
            profile.profileId,
            profileWorkDirectory
          )
        : readLegacyStateFile(stagedLegacyData)
      const mergedLegacyData = join(mergedDirectory, 'profile', BACKUP_PROFILE_DATA_FILE)
      mergeLegacyProfileJsonFile({
        liveLegacyJsonPath: profile.dataFile,
        backupState,
        outputJsonPath: mergedLegacyData,
        stats
      })
      replaceWith(mergedLegacyData, profile.dataFile)
      rmSync(profileWorkDirectory, { recursive: true, force: true })
    }
  } else {
    if (hasBackupProfileDatabase) {
      moveOutSidecars(profile.databaseFile)
      ops.push({ kind: 'place', source: stagedProfileDatabase, target: profile.databaseFile })
    }
    if (hasBackupLegacyData) {
      ops.push({ kind: 'place', source: stagedLegacyData, target: profile.dataFile })
    }
  }

  // Attachment and bot history files: add missing files only; existing local files always win.
  for (const directoryName of BACKUP_DATA_DIRECTORIES) {
    const stagedDirectory = join(payloadDirectory, 'data', directoryName)
    if (!isDirectoryEntry(stagedDirectory)) {
      continue
    }
    const targetDirectory = join(userDataPath, directoryName)
    for (const file of listPayloadFiles(stagedDirectory)) {
      const target = join(targetDirectory, ...file.relative)
      if (!isWithinRoot(targetDirectory, target)) {
        throw new BackupRestoreError('unsafe-path', file.relative.join('/'))
      }
      addMissing(file.sourcePath, target)
    }
  }

  // Bot home files and memory: fill missing files; never overwrite local bot content.
  const stagedBotsRoot = join(payloadDirectory, 'bots')
  const stagedBotFolders = listDirectoryNames(stagedBotsRoot)
    .filter(isSafeArchiveSegment)
    .filter((folder) => isDirectoryEntry(join(stagedBotsRoot, folder)))
  for (const folder of stagedBotFolders) {
    const stagedBotDirectory = join(stagedBotsRoot, folder)
    const targetBotDirectory = join(botsRootPath, folder)
    for (const fileName of BOT_HOME_ALLOWLIST_FILES) {
      addMissing(join(stagedBotDirectory, fileName), join(targetBotDirectory, fileName))
    }
    const stagedMemoryDirectory = join(stagedBotDirectory, BOT_MEMORY_DIRECTORY_NAME)
    if (!isDirectoryEntry(stagedMemoryDirectory)) {
      continue
    }
    const targetMemoryDirectory = join(targetBotDirectory, BOT_MEMORY_DIRECTORY_NAME)
    for (const file of listPayloadFiles(stagedMemoryDirectory)) {
      const relativeBotPath = `${BOT_MEMORY_DIRECTORY_NAME}/${file.relative.join('/')}`
      if (!isAllowedBotHomeRelativePath(relativeBotPath)) {
        continue
      }
      const target = join(targetMemoryDirectory, ...file.relative)
      if (!isWithinRoot(targetMemoryDirectory, target)) {
        throw new BackupRestoreError('unsafe-path', relativeBotPath)
      }
      addMissing(file.sourcePath, target)
    }
  }

  return ops
}

export function validateStagedPayload(
  stagingDirectory: string,
  profile: ActiveProfileLocation
): void {
  const payloadDirectory = join(stagingDirectory, 'payload')
  const stagedProfileDatabase = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATABASE_FILE)
  if (entryExists(stagedProfileDatabase)) {
    sanitizeProfileStateSnapshot(stagedProfileDatabase, {
      destinationProfileId: profile.profileId
    })
    removeSqliteSidecars(stagedProfileDatabase)
  }
  const stagedLegacyData = join(payloadDirectory, 'profile', BACKUP_PROFILE_DATA_FILE)
  if (entryExists(stagedLegacyData)) {
    const parsed: unknown = JSON.parse(readFileSync(stagedLegacyData, 'utf-8'))
    const sanitized = sanitizeLegacyProfileState(parsed).value
    writeFileSync(stagedLegacyData, `${JSON.stringify(sanitized, null, 2)}\n`, 'utf-8')
  }
  for (const databaseFile of BACKUP_ROOT_DATABASE_FILES) {
    const stagedDatabase = join(payloadDirectory, 'data', databaseFile)
    if (!entryExists(stagedDatabase)) {
      continue
    }
    if (!quickCheckSqlite(stagedDatabase)) {
      throw new BackupRestoreError('corrupt-database', databaseFile)
    }
    removeSqliteSidecars(stagedDatabase)
  }
}
