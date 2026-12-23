import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import {
  COMPUTER_SYNC_MAX_LOG_LINES,
  COMPUTER_SYNC_PROTOCOL_VERSION,
  type ComputerSyncKind,
  type SyncHlc
} from '../../shared/computer-sync/computer-sync-protocol'

export type StoredSyncRecord = {
  key: string
  kind: ComputerSyncKind
  version: SyncHlc
  hash: string
  deleted?: true
  payload?: unknown
  /** This computer's change watermark, bumped when the record is created, edited locally or received. */
  changeSeq: number
  /** The device whose version this record currently holds. */
  originDeviceId: string
  /** Whether the live value exists in this computer's data. */
  localPresent: boolean
  /** The record came from another computer and still has to be written here. */
  pendingApply: boolean
  /** The value cannot be applied yet (missing bot, project or database); retried each cycle. */
  unmapped?: true
  updatedAt: number
}

export type SyncPeerCursor = {
  environmentId: string
  name?: string
  deviceId?: string
  /** The peer's change watermark this computer has merged through. */
  remoteCursor: number
  /** This computer's change watermark the peer has merged through. */
  sentThroughSeq: number
  syncedOnce: boolean
  lastExchangeAt?: number
  lastSuccessAt?: number
  lastError?: string
  lastSent?: number
  lastReceived?: number
  failures: number
}

export type SyncLogEntry = {
  at: number
  level: 'info' | 'error'
  text: string
}

export type ComputerSyncState = {
  schemaVersion: typeof COMPUTER_SYNC_PROTOCOL_VERSION
  deviceId: string
  deviceName?: string
  changeSeq: number
  lastHlc: SyncHlc | null
  records: Record<string, StoredSyncRecord>
  peers: Record<string, SyncPeerCursor>
  log: SyncLogEntry[]
  lastSyncAt?: number
  lastServedAt?: number
  lastServedPeerName?: string
  lastError?: string
}

export function freshComputerSyncState(
  deviceId: string = randomUUID(),
  deviceName?: string
): ComputerSyncState {
  return {
    schemaVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
    deviceId,
    ...(deviceName ? { deviceName } : {}),
    changeSeq: 0,
    lastHlc: null,
    records: {},
    peers: {},
    log: []
  }
}

export function appendSyncLog(
  state: ComputerSyncState,
  level: SyncLogEntry['level'],
  text: string,
  now: number
): void {
  state.log.push({ at: now, level, text: text.slice(0, 500) })
  if (state.log.length > COMPUTER_SYNC_MAX_LOG_LINES) {
    state.log.splice(0, state.log.length - COMPUTER_SYNC_MAX_LOG_LINES)
  }
  if (level === 'error') {
    state.lastError = text.slice(0, 500)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readHlc(value: unknown): SyncHlc | null {
  if (!isRecord(value)) {
    return null
  }
  const { t, c, d } = value
  if (
    typeof t !== 'number' ||
    !Number.isInteger(t) ||
    t < 0 ||
    typeof c !== 'number' ||
    !Number.isInteger(c) ||
    c < 0 ||
    typeof d !== 'string' ||
    d.length === 0
  ) {
    return null
  }
  return { t, c, d }
}

function parseState(raw: unknown): ComputerSyncState | null {
  if (!isRecord(raw) || raw.schemaVersion !== COMPUTER_SYNC_PROTOCOL_VERSION) {
    return null
  }
  if (typeof raw.deviceId !== 'string' || raw.deviceId.length === 0) {
    return null
  }
  if (typeof raw.changeSeq !== 'number' || !Number.isInteger(raw.changeSeq)) {
    return null
  }
  if (!isRecord(raw.records) || !isRecord(raw.peers)) {
    return null
  }
  const records: Record<string, StoredSyncRecord> = {}
  for (const [key, value] of Object.entries(raw.records)) {
    if (!isRecord(value) || value.key !== key) {
      return null
    }
    const version = readHlc(value.version)
    if (
      typeof value.kind !== 'string' ||
      !version ||
      typeof value.hash !== 'string' ||
      typeof value.changeSeq !== 'number' ||
      typeof value.originDeviceId !== 'string' ||
      typeof value.localPresent !== 'boolean' ||
      typeof value.pendingApply !== 'boolean'
    ) {
      return null
    }
    records[key] = {
      key,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stored state is validated here; an unknown kind fails the key prefix check on load.
      kind: value.kind as ComputerSyncKind,
      version,
      hash: value.hash,
      ...(value.deleted === true ? { deleted: true } : {}),
      ...(value.payload !== undefined ? { payload: value.payload } : {}),
      changeSeq: value.changeSeq,
      originDeviceId: value.originDeviceId,
      localPresent: value.localPresent,
      pendingApply: value.pendingApply,
      ...(value.unmapped === true ? { unmapped: true } : {}),
      updatedAt: typeof value.updatedAt === 'number' ? value.updatedAt : 0
    }
  }
  const peers: Record<string, SyncPeerCursor> = {}
  for (const [environmentId, value] of Object.entries(raw.peers)) {
    if (!isRecord(value)) {
      continue
    }
    if (
      typeof value.remoteCursor !== 'number' ||
      typeof value.sentThroughSeq !== 'number' ||
      typeof value.syncedOnce !== 'boolean'
    ) {
      continue
    }
    peers[environmentId] = {
      environmentId,
      ...(typeof value.name === 'string' ? { name: value.name } : {}),
      ...(typeof value.deviceId === 'string' ? { deviceId: value.deviceId } : {}),
      remoteCursor: value.remoteCursor,
      sentThroughSeq: value.sentThroughSeq,
      syncedOnce: value.syncedOnce,
      ...(typeof value.lastExchangeAt === 'number' ? { lastExchangeAt: value.lastExchangeAt } : {}),
      ...(typeof value.lastSuccessAt === 'number' ? { lastSuccessAt: value.lastSuccessAt } : {}),
      ...(typeof value.lastError === 'string' ? { lastError: value.lastError } : {}),
      ...(typeof value.lastSent === 'number' ? { lastSent: value.lastSent } : {}),
      ...(typeof value.lastReceived === 'number' ? { lastReceived: value.lastReceived } : {}),
      failures: typeof value.failures === 'number' ? value.failures : 0
    }
  }
  const log: SyncLogEntry[] = Array.isArray(raw.log)
    ? raw.log.flatMap((entry) =>
        isRecord(entry) &&
        typeof entry.at === 'number' &&
        (entry.level === 'info' || entry.level === 'error') &&
        typeof entry.text === 'string'
          ? [{ at: entry.at, level: entry.level, text: entry.text }]
          : []
      )
    : []
  return {
    schemaVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
    deviceId: raw.deviceId,
    ...(typeof raw.deviceName === 'string' ? { deviceName: raw.deviceName } : {}),
    changeSeq: raw.changeSeq,
    lastHlc: readHlc(raw.lastHlc),
    records,
    peers,
    log: log.slice(-COMPUTER_SYNC_MAX_LOG_LINES),
    ...(typeof raw.lastSyncAt === 'number' ? { lastSyncAt: raw.lastSyncAt } : {}),
    ...(typeof raw.lastServedAt === 'number' ? { lastServedAt: raw.lastServedAt } : {}),
    ...(typeof raw.lastServedPeerName === 'string'
      ? { lastServedPeerName: raw.lastServedPeerName }
      : {}),
    ...(typeof raw.lastError === 'string' ? { lastError: raw.lastError } : {})
  }
}

/** A missing or unreadable state file starts fresh; the file is left for inspection on corruption. */
export async function loadComputerSyncState(
  file: string,
  deviceName?: string
): Promise<{ state: ComputerSyncState; fresh: boolean }> {
  try {
    const text = await readFile(file, 'utf8')
    const parsed = parseState(JSON.parse(text) as unknown)
    if (parsed) {
      if (deviceName && !parsed.deviceName) {
        parsed.deviceName = deviceName
      }
      return { state: parsed, fresh: false }
    }
    console.warn(`[computer-sync] ignoring unreadable sync state at ${file}`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn(`[computer-sync] could not read sync state at ${file}:`, error)
    }
  }
  return { state: freshComputerSyncState(randomUUID(), deviceName), fresh: true }
}

export async function saveComputerSyncState(file: string, state: ComputerSyncState): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(state)}\n`, 'utf8')
  try {
    await rename(temp, file)
  } catch {
    await rm(temp, { force: true })
    await writeFile(file, `${JSON.stringify(state)}\n`, 'utf8')
  }
}
