import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

const STORAGE_KEY = 'orca.botWorkerTabHomes.v1'
const MAX_ENTRIES = 500
const MAX_REOPENED_TAB_IDS = 20

export type BotWorkerTabLocation = {
  workspaceKey: string
  homeKey: string
  homeHostId: ExecutionHostId
  targetHostId: ExecutionHostId
}

export type BotWorkerTabLocationEntry = BotWorkerTabLocation & {
  reopenedTabIds: readonly string[]
}

type StoredEntry = BotWorkerTabLocation & { reopenedTabIds: string[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function isExecutionHostId(value: string): value is ExecutionHostId {
  return value === 'local' || value.startsWith('ssh:') || value.startsWith('runtime:')
}

function readStoredEntries(): StoredEntry[] {
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage?.getItem(STORAGE_KEY) : null
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    const entries: StoredEntry[] = []
    for (const value of parsed) {
      if (!isRecord(value)) {
        continue
      }
      const workspaceKey = readStringField(value, 'workspaceKey')
      const homeKey = readStringField(value, 'homeKey')
      const homeHostId = readStringField(value, 'homeHostId')
      const targetHostId = readStringField(value, 'targetHostId')
      if (
        !workspaceKey ||
        !homeKey ||
        !homeHostId ||
        !targetHostId ||
        !isExecutionHostId(homeHostId) ||
        !isExecutionHostId(targetHostId)
      ) {
        continue
      }
      const reopenedTabIds = Array.isArray(value.reopenedTabIds)
        ? value.reopenedTabIds
            .filter((id): id is string => typeof id === 'string' && id.length > 0)
            .slice(-MAX_REOPENED_TAB_IDS)
        : []
      entries.push({ workspaceKey, homeKey, homeHostId, targetHostId, reopenedTabIds })
    }
    return entries.slice(-MAX_ENTRIES)
  } catch {
    return []
  }
}

function writeStoredEntries(entries: readonly StoredEntry[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(-MAX_ENTRIES)))
  } catch {
    // Storage can be full or disabled; the ledger only improves cleanup and reopen protection.
  }
}

function findEntryIndex(
  entries: readonly StoredEntry[],
  workspaceKey: string,
  homeKey: string
): number {
  return entries.findIndex(
    (entry) => entry.workspaceKey === workspaceKey && entry.homeKey === homeKey
  )
}

export function rememberBotWorkerTabLocation(location: BotWorkerTabLocation): void {
  if (!location.workspaceKey || !location.homeKey) {
    return
  }
  const entries = readStoredEntries()
  const index = findEntryIndex(entries, location.workspaceKey, location.homeKey)
  if (index >= 0) {
    const existing = entries[index]!
    entries[index] = {
      ...existing,
      homeHostId: location.homeHostId,
      targetHostId: location.targetHostId
    }
  } else {
    entries.push({ ...location, reopenedTabIds: [] })
  }
  writeStoredEntries(entries)
}

export function findBotWorkerTabLocation(
  workspaceKey: string,
  homeKey: string
): BotWorkerTabLocationEntry | undefined {
  const entries = readStoredEntries()
  const entry = entries[findEntryIndex(entries, workspaceKey, homeKey)]
  return entry
    ? {
        workspaceKey: entry.workspaceKey,
        homeKey: entry.homeKey,
        homeHostId: entry.homeHostId,
        targetHostId: entry.targetHostId,
        reopenedTabIds: entry.reopenedTabIds
      }
    : undefined
}

export function markBotWorkerTabReopened(location: BotWorkerTabLocation, tabId: string): void {
  if (!tabId) {
    return
  }
  const entries = readStoredEntries()
  const index = findEntryIndex(entries, location.workspaceKey, location.homeKey)
  if (index < 0) {
    return
  }
  const entry = entries[index]!
  if (entry.reopenedTabIds.at(-1) === tabId) {
    return
  }
  entry.reopenedTabIds = [...entry.reopenedTabIds.filter((id) => id !== tabId), tabId].slice(
    -MAX_REOPENED_TAB_IDS
  )
  writeStoredEntries(entries)
}

export function isBotWorkerTabReopened(
  workspaceKey: string,
  homeKey: string,
  tabId: string
): boolean {
  const entry = findBotWorkerTabLocation(workspaceKey, homeKey)
  return Boolean(entry?.reopenedTabIds.includes(tabId))
}

export function forgetBotWorkerTabLocation(workspaceKey: string, homeKey: string): void {
  const entries = readStoredEntries()
  const index = findEntryIndex(entries, workspaceKey, homeKey)
  if (index < 0) {
    return
  }
  entries.splice(index, 1)
  writeStoredEntries(entries)
}

export function clearBotWorkerTabReopened(workspaceKey: string, homeKey: string): void {
  const entries = readStoredEntries()
  const index = findEntryIndex(entries, workspaceKey, homeKey)
  const entry = index >= 0 ? entries[index] : undefined
  if (!entry || entry.reopenedTabIds.length === 0) {
    return
  }
  entry.reopenedTabIds = []
  writeStoredEntries(entries)
}

export function _resetBotWorkerTabLedgerForTests(): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.removeItem(STORAGE_KEY)
    }
  } catch {
    // Nothing stored to clear.
  }
}
