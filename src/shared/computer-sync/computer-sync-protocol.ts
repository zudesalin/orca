import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Wire + state protocol for bidirectional whole-profile sync between paired Orca computers. */
export const COMPUTER_SYNC_PROTOCOL_VERSION = 1
export const COMPUTER_SYNC_EXCHANGE_METHOD = 'orchestration.computerSyncExchange'
export const COMPUTER_SYNC_POLL_INTERVAL_MS = 8_000
export const COMPUTER_SYNC_WRITE_DEBOUNCE_MS = 1_200
export const COMPUTER_SYNC_EXCHANGE_TIMEOUT_MS = 30_000
export const COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE = 500
export const COMPUTER_SYNC_MAX_RECORD_BYTES = 512 * 1024
export const COMPUTER_SYNC_MAX_LOG_LINES = 30
/** Tombstones stay long enough for a computer that was offline for weeks to learn about a delete. */
export const COMPUTER_SYNC_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const COMPUTER_SYNC_KINDS = [
  'bot',
  'bot-home',
  'setting',
  'project',
  'worktree',
  'item',
  'session'
] as const
export type ComputerSyncKind = (typeof COMPUTER_SYNC_KINDS)[number]

export const COMPUTER_SYNC_KEY_PREFIXES: Record<ComputerSyncKind, string> = {
  bot: 'bot:',
  'bot-home': 'bot-home:',
  setting: 'setting:',
  project: 'project:',
  worktree: 'worktree:',
  item: 'item:',
  session: 'session:'
}

export function computerSyncKindForKey(key: string): ComputerSyncKind | null {
  for (const kind of COMPUTER_SYNC_KINDS) {
    if (key.startsWith(COMPUTER_SYNC_KEY_PREFIXES[kind])) {
      return kind
    }
  }
  return null
}

export type SyncHlc = { t: number; c: number; d: string }

export const SyncHlcSchema = lazyZodSchema(() =>
  z
    .object({
      t: z.number().int().nonnegative(),
      c: z.number().int().nonnegative(),
      d: z.string().min(1).max(128)
    })
    .strict()
)

export type SyncRecord = {
  key: string
  kind: ComputerSyncKind
  version: SyncHlc
  hash: string
  deleted?: true
  payload?: unknown
}

export const ComputerSyncRecordSchema = lazyZodSchema(() =>
  z
    .object({
      key: z.string().min(1).max(512),
      kind: z.enum(COMPUTER_SYNC_KINDS),
      version: SyncHlcSchema,
      hash: z.string().regex(/^[a-f0-9]{64}$/u),
      deleted: z.literal(true).optional(),
      payload: z.unknown().optional()
    })
    .strict()
)

export const ComputerSyncExchangeParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(COMPUTER_SYNC_PROTOCOL_VERSION),
      deviceId: z.string().min(1).max(128),
      deviceName: z.string().max(200).optional(),
      since: z.number().int().nonnegative(),
      full: z.boolean(),
      records: z.array(ComputerSyncRecordSchema).max(COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE)
    })
    .strict()
)
export type ComputerSyncExchangeParams = z.infer<typeof ComputerSyncExchangeParams>

export type ComputerSyncExchangeStats = {
  received: number
  accepted: number
  conflicts: number
  rejected: number
  sent: number
}

export type ComputerSyncExchangeResult = {
  protocolVersion: typeof COMPUTER_SYNC_PROTOCOL_VERSION
  deviceId: string
  deviceName?: string
  cursor: number
  records: SyncRecord[]
  stats: ComputerSyncExchangeStats
}

export const ComputerSyncExchangeResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(COMPUTER_SYNC_PROTOCOL_VERSION),
      deviceId: z.string().min(1).max(128),
      deviceName: z.string().max(200).optional(),
      cursor: z.number().int().nonnegative(),
      records: z.array(ComputerSyncRecordSchema).max(COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE * 2),
      stats: z
        .object({
          received: z.number().int().nonnegative(),
          accepted: z.number().int().nonnegative(),
          conflicts: z.number().int().nonnegative(),
          rejected: z.number().int().nonnegative(),
          sent: z.number().int().nonnegative()
        })
        .strict()
    })
    .strict()
)

export type ComputerSyncPeerStatus = {
  environmentId: string
  name: string
  deviceId?: string
  remoteCursor: number
  sentThroughSeq: number
  lastExchangeAt?: number
  lastSuccessAt?: number
  lastError?: string
  lastSent?: number
  lastReceived?: number
}

export type ComputerSyncStatus = {
  enabled: boolean
  available: boolean
  deviceId?: string
  deviceName?: string
  syncing: boolean
  lastSyncAt?: number
  lastRoundAt?: number
  lastServedAt?: number
  lastServedPeerName?: string
  lastError?: string
  changeSeq?: number
  recordCount?: number
  pendingApply?: number
  unmappedCount?: number
  peers: ComputerSyncPeerStatus[]
  recentLog: string[]
}

export function emptyComputerSyncStatus(enabled = false): ComputerSyncStatus {
  return {
    enabled,
    available: false,
    syncing: false,
    peers: [],
    recentLog: []
  }
}
