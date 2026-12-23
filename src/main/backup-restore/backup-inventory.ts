import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BackupExcludedNotice,
  BackupFileKind,
  BackupStats
} from '../../shared/backup-restore/backup-restore-contract'
import { BackupRestoreError, errorMessage } from './backup-restore-errors'
import { resolveActiveProfile, type BackupRestoreEnvironment } from './backup-restore-paths'
import {
  BACKUP_DATA_DIRECTORIES,
  BACKUP_PROFILE_DATA_FILE,
  BACKUP_PROFILE_DATABASE_FILE,
  BACKUP_ROOT_DATABASE_FILES,
  BOT_HOME_ALLOWLIST_FILES,
  BOT_MEMORY_DIRECTORY_NAME,
  assertAllowedBackupPayloadPath,
  isAllowedBotHomeRelativePath,
  isAllowedBackupPayloadPath,
  isSafeArchiveSegment
} from './backup-archive-paths'
import {
  createSqliteSnapshot,
  quickCheckSqlite,
  sanitizeLegacyProfileState,
  sanitizeProfileStateSnapshot
} from './backup-sqlite'
import {
  readLegacyProfileStats,
  readProfileStateStats,
  readTableCount
} from './backup-sqlite-stats'

export const BACKUP_EXCLUDED_NOTICE: BackupExcludedNotice = {
  credentials: [
    'OS keychain and protected secret slots',
    'orca-e2ee-keypair.json',
    'agent-session-authority.key',
    'orca-devices.json',
    'orca-secret-protection.json',
    'account-session.json.enc',
    'lark/apps.enc',
    'browser passwords and secure storage',
    'bot workspace files and arbitrary credentials'
  ],
  runtime: [
    'logs and caches',
    'Crashpad, GPU, IndexedDB, Local Storage and Session Storage',
    'lock files, pid files and daemon sockets',
    'temporary and runtime blobs',
    'machine-local profile index, runtime state and host installation files',
    'computer sync working state and GitHub and model caches'
  ]
}

export type BackupInventoryEntry = {
  archivePath: string
  sourcePath: string
  kind: BackupFileKind
}

export type BackupInventory = {
  entries: BackupInventoryEntry[]
  redactedSecrets: string[]
  stats: BackupStats
}

function isRegularFile(path: string): boolean {
  try {
    return lstatSync(path).isFile()
  } catch {
    return false
  }
}

function isDirectory(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

function kindForFileName(name: string): BackupFileKind {
  const lower = name.toLowerCase()
  if (lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.endsWith('.sqlite3')) {
    return 'sqlite'
  }
  if (lower.endsWith('.json')) {
    return 'json'
  }
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return 'markdown'
  }
  if (lower.endsWith('.txt')) {
    return 'text'
  }
  if (/\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)$/u.test(lower)) {
    return 'image'
  }
  return 'binary'
}

function listRegularFilesRecursive(root: string, relativePrefix = '', depth = 0): string[] {
  if (depth > 32) {
    return []
  }
  const directory = relativePrefix ? join(root, ...relativePrefix.split('/')) : root
  let names: string[]
  try {
    names = readdirSync(directory).sort()
  } catch (error) {
    throw new BackupRestoreError(
      'backup-failed',
      `${relativePrefix || root}: ${errorMessage(error)}`
    )
  }
  const files: string[] = []
  for (const name of names) {
    const relative = relativePrefix ? `${relativePrefix}/${name}` : name
    if (!isSafeArchiveSegment(name)) {
      continue
    }
    const absolute = join(directory, name)
    let stats
    try {
      stats = lstatSync(absolute)
    } catch {
      continue
    }
    if (stats.isSymbolicLink()) {
      continue
    }
    if (stats.isDirectory()) {
      files.push(...listRegularFilesRecursive(root, relative, depth + 1))
    } else if (stats.isFile()) {
      files.push(relative)
    }
  }
  return files
}

export function collectBackupInventory(
  env: BackupRestoreEnvironment,
  workDirectory: string
): BackupInventory {
  mkdirSync(workDirectory, { recursive: true })
  const entries: BackupInventoryEntry[] = []
  const redacted = new Set<string>()
  const profile = resolveActiveProfile(env.userDataPath)
  let legacyValue: unknown
  let stateStats: ReturnType<typeof readProfileStateStats> | null = null

  if (isRegularFile(profile.dataFile)) {
    let raw: unknown
    try {
      raw = JSON.parse(readFileSync(profile.dataFile, 'utf-8'))
    } catch (error) {
      throw new BackupRestoreError(
        'backup-failed',
        `${BACKUP_PROFILE_DATA_FILE}: ${errorMessage(error)}`
      )
    }
    const sanitized = sanitizeLegacyProfileState(raw)
    legacyValue = sanitized.value
    for (const slot of sanitized.redactedSecrets) {
      redacted.add(slot)
    }
    const sanitizedPath = join(workDirectory, `legacy-${BACKUP_PROFILE_DATA_FILE}`)
    writeFileSync(sanitizedPath, `${JSON.stringify(sanitized.value, null, 2)}\n`, 'utf-8')
    entries.push({
      archivePath: `payload/profile/${BACKUP_PROFILE_DATA_FILE}`,
      sourcePath: sanitizedPath,
      kind: 'json'
    })
  }

  if (isRegularFile(profile.databaseFile)) {
    const snapshotPath = join(workDirectory, BACKUP_PROFILE_DATABASE_FILE)
    try {
      createSqliteSnapshot(profile.databaseFile, snapshotPath)
    } catch (error) {
      throw new BackupRestoreError(
        'backup-failed',
        `${BACKUP_PROFILE_DATABASE_FILE}: ${errorMessage(error)}`
      )
    }
    let sanitized: ReturnType<typeof sanitizeProfileStateSnapshot>
    try {
      sanitized = sanitizeProfileStateSnapshot(snapshotPath)
    } catch (error) {
      throw new BackupRestoreError(
        'backup-failed',
        `${BACKUP_PROFILE_DATABASE_FILE}: ${errorMessage(error)}`
      )
    }
    for (const slot of sanitized.redactedSecrets) {
      redacted.add(slot)
    }
    stateStats = readProfileStateStats(snapshotPath)
    entries.push({
      archivePath: `payload/profile/${BACKUP_PROFILE_DATABASE_FILE}`,
      sourcePath: snapshotPath,
      kind: 'sqlite'
    })
  }

  let runs = 0
  let chatSessions = 0
  let botItems = 0
  for (const databaseFile of BACKUP_ROOT_DATABASE_FILES) {
    const sourcePath = join(env.userDataPath, databaseFile)
    if (!isRegularFile(sourcePath)) {
      continue
    }
    const snapshotPath = join(workDirectory, databaseFile)
    try {
      createSqliteSnapshot(sourcePath, snapshotPath)
    } catch (error) {
      throw new BackupRestoreError('backup-failed', `${databaseFile}: ${errorMessage(error)}`)
    }
    if (!quickCheckSqlite(snapshotPath)) {
      throw new BackupRestoreError('backup-failed', `${databaseFile}: integrity check failed`)
    }
    if (databaseFile === 'orchestration.db') {
      runs = readTableCount(snapshotPath, 'runs')
    } else if (databaseFile === 'agent-session-domain.db') {
      chatSessions = readTableCount(snapshotPath, 'agent_session_records')
    } else if (databaseFile === 'bot-items.sqlite') {
      botItems = readTableCount(snapshotPath, 'items')
    }
    const archivePath = `payload/data/${databaseFile}`
    assertAllowedBackupPayloadPath(archivePath)
    entries.push({ archivePath, sourcePath: snapshotPath, kind: 'sqlite' })
  }

  for (const directoryName of BACKUP_DATA_DIRECTORIES) {
    const directory = join(env.userDataPath, directoryName)
    if (!isDirectory(directory)) {
      continue
    }
    for (const relative of listRegularFilesRecursive(directory)) {
      const archivePath = `payload/data/${directoryName}/${relative}`
      if (!isAllowedBackupPayloadPath(archivePath)) {
        continue
      }
      entries.push({
        archivePath,
        sourcePath: join(directory, ...relative.split('/')),
        kind: kindForFileName(relative)
      })
    }
  }

  if (isDirectory(env.botsRootPath)) {
    let folders: string[] = []
    try {
      folders = readdirSync(env.botsRootPath)
        .filter((folder) => isSafeArchiveSegment(folder))
        .sort()
    } catch (error) {
      throw new BackupRestoreError('backup-failed', errorMessage(error))
    }
    for (const folder of folders) {
      const botDirectory = join(env.botsRootPath, folder)
      if (!isDirectory(botDirectory)) {
        continue
      }
      for (const fileName of BOT_HOME_ALLOWLIST_FILES) {
        const sourcePath = join(botDirectory, fileName)
        if (!isRegularFile(sourcePath)) {
          continue
        }
        const archivePath = `payload/bots/${folder}/${fileName}`
        assertAllowedBackupPayloadPath(archivePath)
        entries.push({ archivePath, sourcePath, kind: kindForFileName(fileName) })
      }
      const memoryDirectory = join(botDirectory, BOT_MEMORY_DIRECTORY_NAME)
      if (isDirectory(memoryDirectory)) {
        for (const relative of listRegularFilesRecursive(memoryDirectory)) {
          const botRelative = `${BOT_MEMORY_DIRECTORY_NAME}/${relative}`
          if (!isAllowedBotHomeRelativePath(botRelative)) {
            continue
          }
          const archivePath = `payload/bots/${folder}/${botRelative}`
          entries.push({
            archivePath,
            sourcePath: join(memoryDirectory, ...relative.split('/')),
            kind: kindForFileName(relative)
          })
        }
      }
    }
  }

  const legacyStats = readLegacyProfileStats(legacyValue)
  const stats: BackupStats = {
    bots: stateStats?.bots ?? legacyStats.bots,
    projects: stateStats?.projects ?? legacyStats.projects,
    worktrees: stateStats?.worktrees ?? legacyStats.worktrees,
    botItems,
    chatSessions,
    runs
  }

  return {
    entries,
    redactedSecrets: [...redacted].sort(),
    stats
  }
}

export function createBackupWorkDirectory(root: string): string {
  return join(root, randomUUID())
}
