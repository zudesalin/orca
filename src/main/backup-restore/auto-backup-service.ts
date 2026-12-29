import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  AUTO_BACKUP_KEEP_COUNT,
  AutoBackupPersistedStateSchema,
  type AutoBackupAttempt,
  type AutoBackupEntry,
  type AutoBackupStatus,
  type AutoBackupTrigger
} from '../../shared/backup-restore/auto-backup-contract'
import { BACKUP_FILE_EXTENSION } from '../../shared/backup-restore/backup-restore-contract'
import { resolveHostOwnedSetting } from '../../shared/settings/host-owned-settings'
import { compactTimestamp } from './backup-restore-export'
import { errorMessage, isBackupRestoreError } from './backup-restore-errors'
import { getBackupRestorePaths, type BackupRestoreEnvironment } from './backup-restore-paths'
import { readJsonFileSync, writeJsonFileAtomicSync } from './backup-restore-state'
import { exportBackup } from './backup-restore-service'
import { nextAutoBackupAt, normalizeAutoBackupTime } from './auto-backup-schedule'

const AUTO_BACKUP_FILE_PREFIX = 'auto-backup-'

const AUTO_BACKUP_FILE_PATTERN =
  /^auto-backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-[0-9a-f]{8})?\.orca-backup$/u

let autoBackupRunning = false

export function autoBackupFileName(timestamp: number, suffix?: string): string {
  return `${AUTO_BACKUP_FILE_PREFIX}${compactTimestamp(timestamp)}${
    suffix ? `-${suffix}` : ''
  }${BACKUP_FILE_EXTENSION}`
}

export function parseAutoBackupFileName(name: string): number | null {
  const match = AUTO_BACKUP_FILE_PATTERN.exec(name)
  if (!match) {
    return null
  }
  const [, year, month, day, hours, minutes, seconds] = match
  const timestamp = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hours),
    Number(minutes),
    Number(seconds)
  )
  return Number.isFinite(timestamp) ? timestamp : null
}

export function listAutoBackupEntries(userDataPath: string): AutoBackupEntry[] {
  const root = getBackupRestorePaths(userDataPath).autoBackupsRoot
  if (!existsSync(root)) {
    return []
  }
  let names: string[]
  try {
    names = readdirSync(root)
  } catch {
    return []
  }
  const entries: AutoBackupEntry[] = []
  for (const name of names) {
    const completedAt = parseAutoBackupFileName(name)
    if (completedAt === null) {
      continue
    }
    const backupPath = join(root, name)
    try {
      const stats = lstatSync(backupPath)
      if (!stats.isFile() || stats.isSymbolicLink()) {
        continue
      }
      entries.push({ backupPath, completedAt, sizeBytes: stats.size })
    } catch {
      // A file removed while listing is simply absent.
    }
  }
  return entries.sort(
    (left, right) =>
      right.completedAt - left.completedAt || right.backupPath.localeCompare(left.backupPath)
  )
}

function readPersistedState(userDataPath: string): {
  schemaVersion: 1
  lastAttempt?: AutoBackupAttempt
  lastSuccess?: AutoBackupEntry
} {
  const raw = readJsonFileSync(getBackupRestorePaths(userDataPath).autoBackupStatusFile)
  const parsed = AutoBackupPersistedStateSchema.safeParse(raw)
  return parsed.success ? parsed.data : { schemaVersion: 1 }
}

function writePersistedState(
  userDataPath: string,
  state: {
    schemaVersion: 1
    lastAttempt?: AutoBackupAttempt
    lastSuccess?: AutoBackupEntry
  }
): void {
  writeJsonFileAtomicSync(getBackupRestorePaths(userDataPath).autoBackupStatusFile, state)
}

function resolveLastSuccess(
  persisted: AutoBackupEntry | undefined,
  newestEntry: AutoBackupEntry | undefined
): AutoBackupEntry | undefined {
  if (!persisted) {
    return newestEntry
  }
  if (!newestEntry) {
    return persisted
  }
  return persisted.completedAt >= newestEntry.completedAt ? persisted : newestEntry
}

export function readAutoBackupLastSuccess(userDataPath: string): AutoBackupEntry | undefined {
  const persisted = readPersistedState(userDataPath)
  const newestEntry = listAutoBackupEntries(userDataPath)[0]
  return resolveLastSuccess(persisted.lastSuccess, newestEntry)
}

export function rotateAutoBackups(options: {
  userDataPath: string
  keepCount?: number
  protectedPaths?: readonly string[]
}): string[] {
  const keepCount = Math.max(1, Math.floor(options.keepCount ?? AUTO_BACKUP_KEEP_COUNT))
  const entries = listAutoBackupEntries(options.userDataPath)
  const kept = new Set<string>()
  for (const protectedPath of options.protectedPaths ?? []) {
    if (kept.size >= keepCount) {
      break
    }
    if (entries.some((entry) => entry.backupPath === protectedPath)) {
      kept.add(protectedPath)
    }
  }
  for (const entry of entries) {
    if (kept.size >= keepCount) {
      break
    }
    kept.add(entry.backupPath)
  }
  const removed: string[] = []
  for (const entry of entries) {
    if (kept.has(entry.backupPath)) {
      continue
    }
    try {
      rmSync(entry.backupPath, { force: true })
      removed.push(entry.backupPath)
    } catch {
      // Removing an old automatic backup is best effort.
    }
  }
  return removed
}

export type AutoBackupRunResult =
  | { status: 'success'; entry: AutoBackupEntry; removedBackupPaths: string[] }
  | { status: 'failed'; error: string }
  | { status: 'skipped' }

export async function runAutoBackup(params: {
  environment: BackupRestoreEnvironment
  trigger: AutoBackupTrigger
}): Promise<AutoBackupRunResult> {
  if (autoBackupRunning) {
    return { status: 'skipped' }
  }
  autoBackupRunning = true
  const { environment, trigger } = params
  const paths = getBackupRestorePaths(environment.userDataPath)
  const startedAt = environment.now()
  try {
    let backupPath = join(paths.autoBackupsRoot, autoBackupFileName(startedAt))
    if (existsSync(backupPath)) {
      backupPath = join(
        paths.autoBackupsRoot,
        autoBackupFileName(startedAt, randomUUID().slice(0, 8))
      )
    }
    const result = await exportBackup({
      ...environment,
      backupPath,
      recordStatus: false
    })
    const completedAt = environment.now()
    const entry: AutoBackupEntry = {
      backupPath: result.backupPath,
      completedAt,
      sizeBytes: result.sizeBytes
    }
    const removedBackupPaths = rotateAutoBackups({
      userDataPath: environment.userDataPath,
      protectedPaths: [entry.backupPath]
    })
    try {
      writePersistedState(environment.userDataPath, {
        schemaVersion: 1,
        lastAttempt: {
          startedAt,
          completedAt,
          status: 'success',
          trigger,
          backupPath: entry.backupPath,
          sizeBytes: entry.sizeBytes
        },
        lastSuccess: entry
      })
    } catch {
      // A read-only status file must not fail a completed backup.
    }
    return { status: 'success', entry, removedBackupPaths }
  } catch (error) {
    if (isBackupRestoreError(error, 'busy')) {
      return { status: 'skipped' }
    }
    const message = errorMessage(error)
    const completedAt = environment.now()
    try {
      const previous = readPersistedState(environment.userDataPath)
      writePersistedState(environment.userDataPath, {
        schemaVersion: 1,
        lastAttempt: {
          startedAt,
          completedAt,
          status: 'failed',
          trigger,
          error: message
        },
        ...(previous.lastSuccess ? { lastSuccess: previous.lastSuccess } : {})
      })
    } catch {
      // The failure result is still returned when the status file cannot be written.
    }
    return { status: 'failed', error: message }
  } finally {
    autoBackupRunning = false
  }
}

export function getAutoBackupStatus(args: {
  userDataPath: string
  settings: { autoBackupEnabled?: unknown; autoBackupTime?: unknown }
  now?: number
}): AutoBackupStatus {
  const now = args.now ?? Date.now()
  const hostSettings: Readonly<Record<string, unknown>> = {
    autoBackupEnabled: args.settings.autoBackupEnabled,
    autoBackupTime: args.settings.autoBackupTime
  }
  const enabled = resolveHostOwnedSetting(hostSettings, 'autoBackupEnabled')
  const time = normalizeAutoBackupTime(resolveHostOwnedSetting(hostSettings, 'autoBackupTime'))
  const persisted = readPersistedState(args.userDataPath)
  const backups = listAutoBackupEntries(args.userDataPath)
  const lastSuccess = resolveLastSuccess(persisted.lastSuccess, backups[0])
  const nextScheduledAt = enabled
    ? nextAutoBackupAt({ now, time, lastSuccessAt: lastSuccess?.completedAt })
    : undefined
  return {
    enabled,
    time,
    keepCount: AUTO_BACKUP_KEEP_COUNT,
    running: autoBackupRunning,
    ...(nextScheduledAt !== undefined ? { nextScheduledAt } : {}),
    ...(persisted.lastAttempt ? { lastAttempt: persisted.lastAttempt } : {}),
    ...(lastSuccess ? { lastSuccess } : {}),
    backups
  }
}
