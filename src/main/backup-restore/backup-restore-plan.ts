import { readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import {
  BACKUP_DATA_DIRECTORIES,
  BACKUP_PROFILE_DATA_FILE,
  BACKUP_PROFILE_DATABASE_FILE,
  BACKUP_ROOT_DATABASE_FILES,
  BOT_HOME_ALLOWLIST_FILES,
  BOT_MEMORY_DIRECTORY_NAME,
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
import { entryExists, isDirectoryEntry, listDirectoryNames } from './backup-restore-fs'

const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const

export type PlannedOp =
  | { kind: 'move-out'; target: string }
  | { kind: 'place'; source: string; target: string }

export function buildRestorePlan(params: {
  userDataPath: string
  botsRootPath: string
  stagingDirectory: string
  profile: ActiveProfileLocation
}): PlannedOp[] {
  const { userDataPath, botsRootPath, stagingDirectory, profile } = params
  const payloadDirectory = join(stagingDirectory, 'payload')
  const ops: PlannedOp[] = []

  const moveOutIfExists = (target: string): void => {
    if (entryExists(target)) {
      ops.push({ kind: 'move-out', target })
    }
  }
  const replaceEntry = (stagedPath: string, target: string): void => {
    moveOutIfExists(target)
    if (entryExists(stagedPath)) {
      ops.push({ kind: 'place', source: stagedPath, target })
    }
  }

  for (const databaseFile of BACKUP_ROOT_DATABASE_FILES) {
    const target = join(userDataPath, databaseFile)
    for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
      moveOutIfExists(`${target}${suffix}`)
    }
    replaceEntry(join(payloadDirectory, 'data', databaseFile), target)
  }

  const legacyDirectory = dirname(profile.dataFile)
  const legacyBase = basename(profile.dataFile)
  for (const name of listDirectoryNames(legacyDirectory).sort()) {
    if (name.startsWith(`${legacyBase}.bak.`) || name.startsWith(`${legacyBase}.sqlite-export.`)) {
      moveOutIfExists(join(legacyDirectory, name))
    }
  }
  replaceEntry(join(payloadDirectory, 'profile', BACKUP_PROFILE_DATA_FILE), profile.dataFile)

  const profileDirectory = dirname(profile.databaseFile)
  const profileDatabaseBase = basename(profile.databaseFile)
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    moveOutIfExists(`${profile.databaseFile}${suffix}`)
  }
  for (const name of listDirectoryNames(profileDirectory).sort()) {
    if (name !== profileDatabaseBase && name.startsWith(`${profileDatabaseBase}.`)) {
      moveOutIfExists(join(profileDirectory, name))
    }
  }
  replaceEntry(
    join(payloadDirectory, 'profile', BACKUP_PROFILE_DATABASE_FILE),
    profile.databaseFile
  )

  for (const directoryName of BACKUP_DATA_DIRECTORIES) {
    replaceEntry(join(payloadDirectory, 'data', directoryName), join(userDataPath, directoryName))
  }

  const stagedBotsRoot = join(payloadDirectory, 'bots')
  const stagedBotFolders = listDirectoryNames(stagedBotsRoot)
    .filter(isSafeArchiveSegment)
    .filter((folder) => isDirectoryEntry(join(stagedBotsRoot, folder)))
  const existingBotFolders = listDirectoryNames(botsRootPath)
    .filter(isSafeArchiveSegment)
    .filter((folder) => isDirectoryEntry(join(botsRootPath, folder)))
  const allBotFolders = [...new Set([...stagedBotFolders, ...existingBotFolders])].sort()
  for (const folder of allBotFolders) {
    const stagedBotDirectory = join(stagedBotsRoot, folder)
    const targetBotDirectory = join(botsRootPath, folder)
    for (const fileName of BOT_HOME_ALLOWLIST_FILES) {
      replaceEntry(join(stagedBotDirectory, fileName), join(targetBotDirectory, fileName))
    }
    const stagedMemoryDirectory = join(stagedBotDirectory, BOT_MEMORY_DIRECTORY_NAME)
    const targetMemoryDirectory = join(targetBotDirectory, BOT_MEMORY_DIRECTORY_NAME)
    replaceEntry(stagedMemoryDirectory, targetMemoryDirectory)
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
