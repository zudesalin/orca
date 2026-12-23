import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  SESSION_ARCHIVE_FORMAT_VERSION,
  SESSION_ITEM_PREVIEW_CHARS,
  SESSION_MAX_ITEM_BYTES,
  SESSION_MAX_PARTS,
  SESSION_PART_MAX_BYTES,
  SESSION_TITLE_MAX_CHARS,
  utf8ByteLength,
  type SessionArchiveItem,
  type SessionPartPayload
} from '../../shared/computer-sync/computer-sync-session'

export type BotHomeRef = { botId: string; botName: string }
export type NativeState = { epoch: string; lastSequence: number; lastActivityAt: number }

/** Session ids of a bot's Look around / Tidy-up background runs: maintenance, never chats. */
export function parseBackgroundRunSessions(raw: string | null): Set<string> {
  const ids = new Set<string>()
  if (!raw) {
    return ids
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw) as unknown
  } catch {
    return ids
  }
  if (!isObject(parsed) || !isObject(parsed.bots)) {
    return ids
  }
  const addRuns = (value: unknown): void => {
    if (!Array.isArray(value)) {
      return
    }
    for (const run of value) {
      if (isObject(run) && typeof run.sessionId === 'string') {
        ids.add(run.sessionId)
      }
    }
  }
  const addPast = (value: unknown): void => {
    if (!Array.isArray(value)) {
      return
    }
    for (const id of value) {
      if (typeof id === 'string') {
        ids.add(id)
      }
    }
  }
  for (const state of Object.values(parsed.bots)) {
    if (!isObject(state)) {
      continue
    }
    addRuns(state.runs)
    addPast(state.pastSessionIds)
    if (Array.isArray(state.suggestions)) {
      for (const suggestion of state.suggestions) {
        if (isObject(suggestion) && typeof suggestion.runSessionId === 'string') {
          ids.add(suggestion.runSessionId)
        }
      }
    }
    if (isObject(state.tidyUp)) {
      addRuns(state.tidyUp.runs)
      addPast(state.tidyUp.pastSessionIds)
    }
  }
  return ids
}
export type NativeCandidate = {
  sessionId: string
  signature: string
  record: Record<string, unknown>
  bot: BotHomeRef
  state: NativeState
  rows: Record<string, unknown>[]
}

export const SOURCE_CACHE_FILE = '.native-source.json'

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '')
}

export function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function numberOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function botHomes(
  bots: readonly { folderWorkspaceId?: string; id: string; name: string }[]
) {
  const map = new Map<string, BotHomeRef>()
  for (const bot of bots) {
    if (typeof bot.folderWorkspaceId !== 'string' || bot.folderWorkspaceId.length === 0) {
      continue
    }
    map.set(folderWorkspaceKey(bot.folderWorkspaceId), { botId: bot.id, botName: bot.name })
  }
  return map
}

export function convertItem(row: Record<string, unknown>): SessionArchiveItem | null {
  const id = optionalText(row.item_id)
  const raw = optionalText(row.payload_json)
  if (!id || !raw) {
    return null
  }
  let payload: unknown
  try {
    payload = JSON.parse(raw) as unknown
  } catch {
    return null
  }
  if (!isObject(payload)) {
    return null
  }
  const rawBody = isObject(payload.body) ? payload.body : payload
  const kind = optionalText(row.kind) ?? (typeof rawBody.kind === 'string' ? rawBody.kind : 'item')
  const serialized = JSON.stringify(rawBody) ?? 'null'
  const truncated = utf8ByteLength(serialized) > SESSION_MAX_ITEM_BYTES
  const body: unknown = truncated
    ? {
        kind,
        truncated: true,
        preview: serialized.slice(0, SESSION_ITEM_PREVIEW_CHARS)
      }
    : rawBody
  const role =
    optionalText(row.message_role) ?? (typeof rawBody.role === 'string' ? rawBody.role : null)
  return {
    id,
    kind,
    role,
    at: numberOf(payload.observedAt),
    body,
    ...(truncated ? { truncated: true } : {})
  }
}

export function titleOf(
  record: Record<string, unknown>,
  items: readonly SessionArchiveItem[],
  botName: string
): string {
  const named = typeof record.conversationName === 'string' ? record.conversationName.trim() : ''
  if (named) {
    return named.slice(0, SESSION_TITLE_MAX_CHARS)
  }
  const providerTitle = isObject(record.providerConversationTitle)
    ? record.providerConversationTitle.title
    : null
  if (typeof providerTitle === 'string' && providerTitle.trim()) {
    return providerTitle.trim().slice(0, SESSION_TITLE_MAX_CHARS)
  }
  for (const item of items) {
    if (item.kind !== 'message' || item.role !== 'user' || !isObject(item.body)) {
      continue
    }
    const blocks = Array.isArray(item.body.blocks) ? item.body.blocks : []
    for (const block of blocks) {
      if (!isObject(block) || block.type !== 'text' || typeof block.text !== 'string') {
        continue
      }
      const line = block.text.trim().split('\n')[0]?.trim()
      if (line) {
        return line.slice(0, SESSION_TITLE_MAX_CHARS)
      }
    }
  }
  return `${botName} chat`.slice(0, SESSION_TITLE_MAX_CHARS)
}

export function buildParts(input: {
  sessionId: string
  snapshotHash: string
  bot: BotHomeRef
  title: string
  agent: string
  record: Record<string, unknown>
  state: NativeState
  items: readonly SessionArchiveItem[]
  capturedAt: number
  sourceDeviceName?: string
}): SessionPartPayload[] | null {
  const packets: SessionArchiveItem[][] = []
  let current: SessionArchiveItem[] = []
  let currentBytes = 0
  for (const item of input.items) {
    const bytes = utf8ByteLength(JSON.stringify(item) ?? 'null')
    if (current.length > 0 && currentBytes + bytes > SESSION_PART_MAX_BYTES - 2_000) {
      packets.push(current)
      current = []
      currentBytes = 0
    }
    current.push(item)
    currentBytes += bytes
  }
  if (current.length > 0) {
    packets.push(current)
  }
  if (packets.length === 0 || packets.length > SESSION_MAX_PARTS) {
    return null
  }
  const updatedAt = numberOf(input.record.updatedAt) ?? input.state.lastActivityAt
  const createdAt = numberOf(input.record.createdAt) ?? updatedAt
  return packets.map((items, partIndex) => ({
    formatVersion: SESSION_ARCHIVE_FORMAT_VERSION,
    sessionId: input.sessionId,
    snapshotHash: input.snapshotHash,
    partIndex,
    totalParts: packets.length,
    itemCount: input.items.length,
    botId: input.bot.botId,
    botName: input.bot.botName,
    title: input.title,
    agent: input.agent,
    createdAt,
    updatedAt,
    lastActivityAt: input.state.lastActivityAt,
    capturedAt: input.capturedAt,
    ...(input.sourceDeviceName ? { sourceDeviceName: input.sourceDeviceName } : {}),
    items
  }))
}

/**
 * Completed bot chats only: a session is archived when its record lease is released, its journal
 * has visible items, and its workspace is one of this computer's bot homes. Active sessions keep
 * their last completed archive frozen; source records deleted here remove the archive and its
 * parts become tombstones for the other computer.
 */
