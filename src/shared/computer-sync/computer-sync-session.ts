import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Completed bot chat archives travel as self-contained parts, one sync record per part. */
export const SESSION_ARCHIVE_FORMAT_VERSION = 1
export const SESSION_MAX_PARTS = 200
export const SESSION_MAX_ITEM_BYTES = 140_000
export const SESSION_PART_MAX_BYTES = 240_000
export const SESSION_ITEM_PREVIEW_CHARS = 4_000
export const SESSION_TITLE_MAX_CHARS = 200

const SESSION_ID_PATTERN = /^[A-Za-z0-9._-]{1,200}$/u

export function isSafeSessionArchiveId(sessionId: string): boolean {
  return SESSION_ID_PATTERN.test(sessionId) && sessionId !== '.' && sessionId !== '..'
}

export function sessionPartSyncKey(sessionId: string, partIndex: number): string {
  return `session:${sessionId}:part:${partIndex}`
}

export function parseSessionPartSyncKey(
  key: string
): { sessionId: string; partIndex: number } | null {
  if (!key.startsWith('session:')) {
    return null
  }
  const rest = key.slice('session:'.length)
  const marker = rest.lastIndexOf(':part:')
  if (marker <= 0) {
    return null
  }
  const sessionId = rest.slice(0, marker)
  const indexText = rest.slice(marker + ':part:'.length)
  if (!isSafeSessionArchiveId(sessionId) || !/^(?:0|[1-9][0-9]{0,5})$/u.test(indexText)) {
    return null
  }
  return { sessionId, partIndex: Number(indexText) }
}

export type SessionArchiveItem = {
  id: string
  kind: string
  role: string | null
  at: number | null
  body: unknown
  truncated?: true
}

export type SessionPartPayload = {
  formatVersion: typeof SESSION_ARCHIVE_FORMAT_VERSION
  sessionId: string
  snapshotHash: string
  partIndex: number
  totalParts: number
  itemCount: number
  botId: string
  botName?: string
  title: string
  agent: string
  createdAt: number
  updatedAt: number
  lastActivityAt: number
  capturedAt: number
  sourceDeviceName?: string
  items: SessionArchiveItem[]
}

export type SessionArchiveSummary = {
  sessionId: string
  snapshotHash: string
  totalParts: number
  itemCount: number
  botId: string
  botName?: string
  title: string
  agent: string
  createdAt: number
  updatedAt: number
  lastActivityAt: number
  capturedAt: number
  sourceDeviceName?: string
}

export type SessionArchive = SessionArchiveSummary & {
  items: SessionArchiveItem[]
}

export type ComputerSyncSessionListResult = {
  sessions: SessionArchiveSummary[]
}

export type ComputerSyncSessionResult = {
  session: SessionArchive | null
}

export const ComputerSyncSessionParams = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1).max(200)
    })
    .strict()
)
export type ComputerSyncSessionParams = z.infer<typeof ComputerSyncSessionParams>

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

export function parseSessionArchiveItem(value: unknown): SessionArchiveItem | null {
  if (!isObject(value)) {
    return null
  }
  if (typeof value.id !== 'string' || typeof value.kind !== 'string') {
    return null
  }
  if (value.role !== null && typeof value.role !== 'string') {
    return null
  }
  if (value.at !== null && typeof value.at !== 'number') {
    return null
  }
  return {
    id: value.id,
    kind: value.kind,
    role: value.role,
    at: value.at,
    body: value.body,
    ...(value.truncated === true ? { truncated: true } : {})
  }
}

export function parseSessionPartPayload(value: unknown): SessionPartPayload | null {
  if (!isObject(value)) {
    return null
  }
  if (value.formatVersion !== SESSION_ARCHIVE_FORMAT_VERSION) {
    return null
  }
  if (typeof value.sessionId !== 'string' || !isSafeSessionArchiveId(value.sessionId)) {
    return null
  }
  if (typeof value.snapshotHash !== 'string' || !/^[a-f0-9]{64}$/u.test(value.snapshotHash)) {
    return null
  }
  if (
    !Number.isInteger(value.partIndex) ||
    !Number.isInteger(value.totalParts) ||
    (value.partIndex as number) < 0 ||
    (value.totalParts as number) < 1 ||
    (value.partIndex as number) >= (value.totalParts as number) ||
    (value.totalParts as number) > SESSION_MAX_PARTS
  ) {
    return null
  }
  if (!Number.isInteger(value.itemCount) || (value.itemCount as number) < 0) {
    return null
  }
  if (typeof value.botId !== 'string' || typeof value.title !== 'string') {
    return null
  }
  if (typeof value.agent !== 'string') {
    return null
  }
  if (
    !isFiniteNumber(value.createdAt) ||
    !isFiniteNumber(value.updatedAt) ||
    !isFiniteNumber(value.lastActivityAt) ||
    !isFiniteNumber(value.capturedAt)
  ) {
    return null
  }
  if (!Array.isArray(value.items)) {
    return null
  }
  const items: SessionArchiveItem[] = []
  for (const raw of value.items) {
    const item = parseSessionArchiveItem(raw)
    if (!item) {
      return null
    }
    items.push(item)
  }
  return {
    formatVersion: SESSION_ARCHIVE_FORMAT_VERSION,
    sessionId: value.sessionId,
    snapshotHash: value.snapshotHash,
    partIndex: value.partIndex as number,
    totalParts: value.totalParts as number,
    itemCount: value.itemCount as number,
    botId: value.botId,
    ...(typeof value.botName === 'string' ? { botName: value.botName } : {}),
    title: value.title,
    agent: value.agent,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    lastActivityAt: value.lastActivityAt,
    capturedAt: value.capturedAt,
    ...(typeof value.sourceDeviceName === 'string'
      ? { sourceDeviceName: value.sourceDeviceName }
      : {}),
    items
  }
}

export function sessionSummaryOf(payload: SessionPartPayload): SessionArchiveSummary {
  return {
    sessionId: payload.sessionId,
    snapshotHash: payload.snapshotHash,
    totalParts: payload.totalParts,
    itemCount: payload.itemCount,
    botId: payload.botId,
    ...(payload.botName ? { botName: payload.botName } : {}),
    title: payload.title,
    agent: payload.agent,
    createdAt: payload.createdAt,
    updatedAt: payload.updatedAt,
    lastActivityAt: payload.lastActivityAt,
    capturedAt: payload.capturedAt,
    ...(payload.sourceDeviceName ? { sourceDeviceName: payload.sourceDeviceName } : {})
  }
}

export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length
}
