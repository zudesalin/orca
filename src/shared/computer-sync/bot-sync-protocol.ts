import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Wire protocol for one-way, append-only single-bot sync between paired Orca computers. */
export const BOT_SYNC_PROTOCOL_VERSION = 1
export const BOT_SYNC_PUSH_METHOD = 'orchestration.botSyncPush'
export const BOT_SYNC_TIMEOUT_MS = 60_000
export const BOT_SYNC_MAX_SESSIONS = 200
export const BOT_SYNC_MAX_ITEMS_PER_SESSION = 5_000
export const BOT_SYNC_MAX_TOTAL_ITEMS = 15_000
export const BOT_SYNC_MAX_FILES = 500
export const BOT_SYNC_MAX_ITEMS = 2_000
export const BOT_SYNC_MAX_CONFLICTS = 100
export const BOT_SYNC_MAX_BLOB_BASE64_CHARS = 8 * 1024 * 1024

export const BotSyncScopesSchema = lazyZodSchema(() =>
  z.object({ conversations: z.boolean(), botConfig: z.boolean(), items: z.boolean() }).strict()
)
export type BotSyncScopes = z.infer<typeof BotSyncScopesSchema>

export const BotSyncBlobValueSchema = lazyZodSchema(() =>
  z.object({ b64: z.string().max(BOT_SYNC_MAX_BLOB_BASE64_CHARS) }).strict()
)

const SyncRowSchema = lazyZodSchema(() =>
  z.record(
    z.string().min(1).max(128),
    z.union([z.string(), z.number(), z.boolean(), z.null(), BotSyncBlobValueSchema])
  )
)
export type BotSyncRow = z.infer<typeof SyncRowSchema>
export type BotSyncBlobValue = z.infer<typeof BotSyncBlobValueSchema>

export const BotSyncFileSchema = lazyZodSchema(() =>
  z.object({ relativePath: z.string().min(1).max(400), text: z.string().max(300_000) }).strict()
)
export type BotSyncFile = z.infer<typeof BotSyncFileSchema>

export const BotSyncSessionSchema = lazyZodSchema(() =>
  z
    .object({
      sessionId: z.string().min(1).max(256),
      recordJson: z
        .string()
        .min(2)
        .max(4 * 1024 * 1024),
      chatState: SyncRowSchema,
      items: z.array(SyncRowSchema).max(BOT_SYNC_MAX_ITEMS_PER_SESSION)
    })
    .strict()
)
export type BotSyncSession = z.infer<typeof BotSyncSessionSchema>

export const BotSyncPackageSchema = lazyZodSchema(() =>
  z
    .object({
      source: z
        .object({ botId: z.string().min(1).max(256), botName: z.string().max(200) })
        .strict(),
      target: z
        .object({ botId: z.string().min(1).max(256), createIfMissing: z.boolean() })
        .strict(),
      scopes: BotSyncScopesSchema,
      bot: z.unknown().optional(),
      files: z.array(BotSyncFileSchema).max(BOT_SYNC_MAX_FILES),
      sessions: z.array(BotSyncSessionSchema).max(BOT_SYNC_MAX_SESSIONS),
      items: z.array(z.unknown()).max(BOT_SYNC_MAX_ITEMS)
    })
    .strict()
)
export type BotSyncPackage = z.infer<typeof BotSyncPackageSchema>

export const BotSyncPushParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      requestId: z.string().min(1).max(128).optional(),
      dryRun: z.boolean(),
      package: BotSyncPackageSchema
    })
    .strict()
)
export type BotSyncPushParams = z.infer<typeof BotSyncPushParams>

export const BotSyncRequestParams = lazyZodSchema(() =>
  z
    .object({
      sourceBotId: z.string().min(1).max(256),
      environmentId: z.string().min(1).max(256),
      targetBotId: z.string().min(1).max(256),
      createIfMissing: z.boolean(),
      scopes: BotSyncScopesSchema
    })
    .strict()
)
export type BotSyncRequest = z.infer<typeof BotSyncRequestParams>

export const BotSyncCountSchema = lazyZodSchema(() =>
  z
    .object({ added: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() })
    .strict()
)
export type BotSyncCount = z.infer<typeof BotSyncCountSchema>

export const BotSyncStatsSchema = lazyZodSchema(() =>
  z
    .object({
      sessions: BotSyncCountSchema,
      messages: BotSyncCountSchema,
      files: BotSyncCountSchema,
      config: BotSyncCountSchema,
      items: BotSyncCountSchema
    })
    .strict()
)
export type BotSyncStats = z.infer<typeof BotSyncStatsSchema>

export const BotSyncPushResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      dryRun: z.boolean(),
      target: z
        .object({
          botId: z.string().min(1).max(256),
          botName: z.string().max(200),
          created: z.boolean()
        })
        .strict(),
      stats: BotSyncStatsSchema,
      conflicts: z.array(z.string().max(300)).max(BOT_SYNC_MAX_CONFLICTS)
    })
    .strict()
)
export type BotSyncPushResult = z.infer<typeof BotSyncPushResultSchema>

export type BotSyncHostBot = { id: string; name: string; agent: string; paused: boolean }
export type BotSyncHost = {
  environmentId: string
  name: string
  online: boolean
  bots: BotSyncHostBot[]
}
export type BotSyncHostsResult = { hosts: BotSyncHost[] }

export function emptyBotSyncStats(): BotSyncStats {
  return {
    sessions: { added: 0, skipped: 0 },
    messages: { added: 0, skipped: 0 },
    files: { added: 0, skipped: 0 },
    config: { added: 0, skipped: 0 },
    items: { added: 0, skipped: 0 }
  }
}
