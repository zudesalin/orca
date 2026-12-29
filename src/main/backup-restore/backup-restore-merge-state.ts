import { readFileSync } from 'node:fs'
import { isPlainObject } from './backup-sqlite'

export type BackupMergeStats = {
  entriesAdded: number
  entriesUpdated: number
  entriesKeptLocal: number
  domainsAdded: number
  domainsUpdated: number
  tablesMerged: number
  tablesCreated: number
  tablesSkipped: number
  rowsAdded: number
  rowsUpdated: number
  rowsKeptLocal: number
}

export function createBackupMergeStats(): BackupMergeStats {
  return {
    entriesAdded: 0,
    entriesUpdated: 0,
    entriesKeptLocal: 0,
    domainsAdded: 0,
    domainsUpdated: 0,
    tablesMerged: 0,
    tablesCreated: 0,
    tablesSkipped: 0,
    rowsAdded: 0,
    rowsUpdated: 0,
    rowsKeptLocal: 0
  }
}

const SENSITIVE_KEY_PARTS = [
  'secret',
  'passw',
  'pwd',
  'cookie',
  'credential',
  'apikey',
  'api_key',
  'privatekey',
  'private_key',
  'authorization',
  'ownerlease',
  'sessionlink',
  'proxyurl'
]

const TOKEN_KEY_PATTERN = /(?:^|[_.-])token$/u

/** Matches credential-looking keys without hiding ordinary settings such as maxTokens. */
export function isSensitiveBackupKey(key: string): boolean {
  const lower = key.toLowerCase()
  if (SENSITIVE_KEY_PARTS.some((part) => lower.includes(part))) {
    return true
  }
  return lower === 'token' || lower.endsWith('token') || TOKEN_KEY_PATTERN.test(lower)
}

/** Backup credentials never override or seed local secrets; backup export already redacts them too. */
export function sanitizeBackupValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeBackupValue(entry))
  }
  if (!isPlainObject(value)) {
    return value
  }
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (isSensitiveBackupKey(key)) {
      continue
    }
    result[key] = sanitizeBackupValue(entry)
  }
  return result
}

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((entry) => cloneValue(entry)) as T
  }
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      result[key] = cloneValue(entry)
    }
    return result as T
  }
  return value
}

/** Domains where the local value always wins per key and the backup only fills missing keys. */
const LOCAL_WINS_DOMAINS = new Set([
  'settings',
  'ui',
  'onboarding',
  'githubCache',
  'workspaceSession',
  'workspaceSessionsByHostId',
  'remoteLayoutSnapshots',
  'hostRepoCatalogSnapshots',
  'pairedPortForwards',
  'worktreeLineageById',
  'workspaceLineageByChildKey',
  'crossStoreLineageByChildKey',
  'sparsePresetsByRepo',
  'retiredWorktreeNamesByRepo',
  'retiredWorktreeNamesByNamespace',
  'mobileClientTabSelectionsByDeviceId',
  'sshPtyConsumerRecoveries'
])

const RECENCY_FIELDS = [
  'updatedAt',
  'updated_at',
  'modifiedAt',
  'lastActivityAt',
  'last_activity_at',
  'completedAt',
  'completed_at',
  'endedAt',
  'ended_at',
  'startedAt',
  'started_at',
  'createdAt',
  'created_at',
  'addedAt',
  'added_at',
  'savedAt',
  'saved_at',
  'closedAt',
  'closed_at',
  'recordedAt',
  'recorded_at',
  'timestamp',
  'ts'
] as const

const ENTRY_KEY_FIELDS = ['id', 'runId', 'sessionId', 'key', 'legacyPaneKey'] as const

export function timestampValue(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Accept seconds-sized epoch values as well as milliseconds.
    return value > 0 && value < 1e12 ? value * 1000 : value
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value)
    if (Number.isFinite(numeric)) {
      return numeric > 0 && numeric < 1e12 ? numeric * 1000 : numeric
    }
    const parsed = Date.parse(value)
    return Number.isNaN(parsed) ? null : parsed
  }
  return null
}

function entryFreshness(value: Record<string, unknown>): number | null {
  let newest: number | null = null
  for (const field of RECENCY_FIELDS) {
    if (!(field in value)) {
      continue
    }
    const parsed = timestampValue(value[field])
    if (parsed !== null && (newest === null || parsed > newest)) {
      newest = parsed
    }
  }
  return newest
}

type MergeContext = {
  stats: BackupMergeStats
  localWins: boolean
}

function keyedArrayKey(value: unknown): string | null {
  if (!isPlainObject(value)) {
    return null
  }
  for (const field of ENTRY_KEY_FIELDS) {
    const candidate = value[field]
    if (typeof candidate === 'string' && candidate.length > 0) {
      return `${field}:${candidate}`
    }
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return `${field}:${candidate}`
    }
  }
  return null
}

function mergeObjects(
  local: Record<string, unknown>,
  backup: Record<string, unknown>,
  backupWins: boolean,
  context: MergeContext
): Record<string, unknown> {
  const result: Record<string, unknown> = cloneValue(local)
  for (const [key, backupValue] of Object.entries(backup)) {
    if (isSensitiveBackupKey(key)) {
      continue
    }
    if (!(key in result) || result[key] === undefined) {
      result[key] = sanitizeBackupValue(cloneValue(backupValue))
      context.stats.entriesAdded += 1
      continue
    }
    const localValue = result[key]
    if (isPlainObject(localValue) && isPlainObject(backupValue)) {
      result[key] = mergeObjects(localValue, backupValue, backupWins, context)
      continue
    }
    if (Array.isArray(localValue) && Array.isArray(backupValue)) {
      result[key] = mergeArrayValues(
        localValue,
        backupValue,
        backupWins && !context.localWins,
        context
      )
      continue
    }
    if (backupWins && !context.localWins) {
      if (JSON.stringify(localValue) !== JSON.stringify(backupValue)) {
        context.stats.entriesUpdated += 1
      } else {
        context.stats.entriesKeptLocal += 1
      }
      result[key] = sanitizeBackupValue(cloneValue(backupValue))
    } else {
      context.stats.entriesKeptLocal += 1
    }
  }
  return result
}

function mergeKeyedArrays(
  local: readonly unknown[],
  backup: readonly unknown[],
  backupWins: boolean,
  context: MergeContext
): unknown[] {
  const result = local.map((entry) => cloneValue(entry))
  const localIndexByKey = new Map<string, number>()
  result.forEach((entry, index) => {
    const key = keyedArrayKey(entry)
    if (key !== null && !localIndexByKey.has(key)) {
      localIndexByKey.set(key, index)
    }
  })
  for (const backupEntry of backup) {
    const key = keyedArrayKey(backupEntry)
    if (key === null) {
      continue
    }
    const localIndex = localIndexByKey.get(key)
    if (localIndex === undefined) {
      result.push(sanitizeBackupValue(cloneValue(backupEntry)))
      context.stats.entriesAdded += 1
      continue
    }
    const localEntry = result[localIndex]
    if (!isPlainObject(localEntry) || !isPlainObject(backupEntry)) {
      context.stats.entriesKeptLocal += 1
      continue
    }
    const localTime = entryFreshness(localEntry)
    const backupTime = entryFreshness(backupEntry)
    const backupNewer = localTime !== null && backupTime !== null && backupTime > localTime
    if (
      backupNewer ||
      (backupWins && !context.localWins && localTime === null && backupTime === null)
    ) {
      const merged = mergeObjects(localEntry, backupEntry, true, context)
      if (JSON.stringify(merged) !== JSON.stringify(localEntry)) {
        result[localIndex] = merged
        context.stats.entriesUpdated += 1
      } else {
        context.stats.entriesKeptLocal += 1
      }
    } else {
      // Local record exists and is same age or newer; keep it as is.
      context.stats.entriesKeptLocal += 1
    }
  }
  return result
}

function mergeArrayValues(
  local: readonly unknown[],
  backup: readonly unknown[],
  backupWins: boolean,
  context: MergeContext
): unknown[] {
  const keyed =
    backup.length > 0 &&
    backup.every((entry) => keyedArrayKey(entry) !== null) &&
    local.every((entry) => keyedArrayKey(entry) !== null)
  if (keyed) {
    return mergeKeyedArrays(local, backup, backupWins, context)
  }
  if (backupWins && backup.length > 0) {
    context.stats.entriesUpdated += 1
    return backup.map((entry) => sanitizeBackupValue(cloneValue(entry)))
  }
  context.stats.entriesKeptLocal += 1
  return local.map((entry) => cloneValue(entry))
}

function mergeDomainValue(
  domain: string,
  local: unknown,
  backup: unknown,
  stats: BackupMergeStats
): unknown {
  const context: MergeContext = { stats, localWins: LOCAL_WINS_DOMAINS.has(domain) }
  if (local === undefined) {
    stats.entriesAdded += 1
    return sanitizeBackupValue(cloneValue(backup))
  }
  if (backup === undefined) {
    return local
  }
  if (isPlainObject(local) && isPlainObject(backup)) {
    if (domain === 'worktreeMeta' || domain === 'worktreeMetaByIdentity') {
      const result = cloneValue(local)
      for (const [key, backupEntry] of Object.entries(backup)) {
        if (!(key in result) || result[key] === undefined) {
          result[key] = sanitizeBackupValue(cloneValue(backupEntry))
          stats.entriesAdded += 1
          continue
        }
        const localEntry = result[key]
        if (isPlainObject(localEntry) && isPlainObject(backupEntry)) {
          const localTime = entryFreshness(localEntry)
          const backupTime = entryFreshness(backupEntry)
          if (localTime !== null && backupTime !== null && backupTime > localTime) {
            const merged = mergeObjects(localEntry, backupEntry, true, context)
            if (JSON.stringify(merged) !== JSON.stringify(localEntry)) {
              result[key] = merged
              stats.entriesUpdated += 1
            } else {
              stats.entriesKeptLocal += 1
            }
          } else {
            stats.entriesKeptLocal += 1
          }
        } else {
          stats.entriesKeptLocal += 1
        }
      }
      return result
    }
    return mergeObjects(local, backup, !context.localWins, context)
  }
  if (Array.isArray(local) && Array.isArray(backup)) {
    const keyed =
      backup.length > 0 &&
      backup.every((entry) => keyedArrayKey(entry) !== null) &&
      local.every((entry) => keyedArrayKey(entry) !== null)
    if (keyed) {
      return mergeKeyedArrays(local, backup, !context.localWins, context)
    }
    if (local.length === 0 && backup.length > 0 && !context.localWins) {
      stats.entriesAdded += backup.length
      return backup.map((entry) => sanitizeBackupValue(cloneValue(entry)))
    }
    stats.entriesKeptLocal += 1
    return local.map((entry) => cloneValue(entry))
  }
  // Scalars or type mismatches: local wins, backup only fills missing domains.
  stats.entriesKeptLocal += 1
  return local
}

export function mergeBackupStateDomains(
  localState: Record<string, unknown>,
  backupState: Record<string, unknown>,
  stats: BackupMergeStats = createBackupMergeStats()
): {
  state: Record<string, unknown>
  changedDomains: string[]
  stats: BackupMergeStats
} {
  const merged: Record<string, unknown> = {}
  const changedDomains: string[] = []
  for (const [domain, localValue] of Object.entries(localState)) {
    if (!(domain in backupState)) {
      merged[domain] = cloneValue(localValue)
      continue
    }
    const before = JSON.stringify(localValue)
    const next = mergeDomainValue(domain, localValue, backupState[domain], stats)
    merged[domain] = next
    if (JSON.stringify(next) !== before) {
      changedDomains.push(domain)
      stats.domainsUpdated += 1
    }
  }
  for (const [domain, backupValue] of Object.entries(backupState)) {
    if (domain in localState) {
      continue
    }
    merged[domain] = sanitizeBackupValue(cloneValue(backupValue))
    changedDomains.push(domain)
    stats.domainsAdded += 1
    stats.entriesAdded += 1
  }
  return { state: merged, changedDomains, stats }
}

export function readLegacyStateFile(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf-8'))
  if (!isPlainObject(parsed)) {
    throw new Error('Backup profile JSON is invalid')
  }
  return parsed
}
