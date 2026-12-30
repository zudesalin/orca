import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

/** Wire protocol for one-way, append-only single-bot sync between paired Orca computers. */
export const BOT_SYNC_PROTOCOL_VERSION = 1
export type BotSyncProtocolVersion = typeof BOT_SYNC_PROTOCOL_VERSION
export const BOT_SYNC_PUSH_METHOD = 'orchestration.botSyncPush'
export const BOT_SYNC_PUSH_CHUNK_METHOD = 'orchestration.botSyncPushChunk'
export const BOT_SYNC_PROJECT_BEGIN_METHOD = 'orchestration.botSyncProjectBegin'
export const BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD = 'orchestration.botSyncProjectBeginChunk'
export const BOT_SYNC_PROJECT_FILES_METHOD = 'orchestration.botSyncProjectFiles'
export const BOT_SYNC_PROJECT_CHUNK_METHOD = 'orchestration.botSyncProjectChunk'
export const BOT_SYNC_PACKAGE_BEGIN_METHOD = 'orchestration.botSyncPackageBegin'
export const BOT_SYNC_PACKAGE_CHUNK_METHOD = 'orchestration.botSyncPackageChunk'
export const BOT_SYNC_TARGET_INFO_METHOD = 'orchestration.botSyncTargetInfo'
/** File package format: one streamed archive sent in raw 256 KiB chunks instead of JSON RPC payloads. */
export const BOT_SYNC_PACKAGE_FORMAT_VERSION = 1
export const BOT_SYNC_PACKAGE_CHUNK_BYTES = 256 * 1024
export const BOT_SYNC_PACKAGE_CHUNK_BASE64_MAX = 4 * Math.ceil(BOT_SYNC_PACKAGE_CHUNK_BYTES / 3)
export const BOT_SYNC_PACKAGE_CHUNK_RETRIES = 2
export const BOT_SYNC_PACKAGE_TIMEOUT_MS = 120_000
export const BOT_SYNC_PACKAGE_MAX_BYTES = 8 * 1024 * 1024 * 1024
export const BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES = 32 * 1024 * 1024
export const BOT_SYNC_PACKAGE_MAX_FILES = 10_000
export const BOT_SYNC_TIMEOUT_MS = 60_000
export const BOT_SYNC_PROJECT_TIMEOUT_MS = 120_000
export const BOT_SYNC_PAYLOAD_CHUNK_TIMEOUT_MS = 120_000
/** UTF-8 JSON bytes per chunked sync payload; base64 JSON stays well under the 768 KiB RPC request limit. */
export const BOT_SYNC_PAYLOAD_CHUNK_BYTES = 256 * 1024
export const BOT_SYNC_PAYLOAD_CHUNK_BASE64_MAX = 4 * Math.ceil(BOT_SYNC_PAYLOAD_CHUNK_BYTES / 3)
export const BOT_SYNC_PAYLOAD_CHUNK_RETRIES = 2
export const BOT_SYNC_MAX_SESSIONS = 200
export const BOT_SYNC_MAX_ITEMS_PER_SESSION = 5_000
export const BOT_SYNC_MAX_TOTAL_ITEMS = 15_000
export const BOT_SYNC_MAX_FILES = 500
export const BOT_SYNC_MAX_ITEMS = 2_000
export const BOT_SYNC_MAX_CONFLICTS = 100
export const BOT_SYNC_MAX_BLOB_BASE64_CHARS = 8 * 1024 * 1024
export const BOT_SYNC_MAX_PROJECTS = 64
export const BOT_SYNC_MAX_PROJECT_FILES = 50_000
export const BOT_SYNC_MAX_PROJECT_DIRS = 10_000
export const BOT_SYNC_PROJECT_FILES_PAGE_SIZE = 400
/** Raw bytes per project file chunk; base64 JSON stays under the 1 MiB runtime RPC frame limit. */
export const BOT_SYNC_PROJECT_CHUNK_BYTES = 256 * 1024
export const BOT_SYNC_PROJECT_CHUNK_BASE64_MAX = 4 * Math.ceil(BOT_SYNC_PROJECT_CHUNK_BYTES / 3)
export const BOT_SYNC_PROJECT_CHUNK_RETRIES = 2

export const BotSyncScopesSchema = lazyZodSchema(() =>
  z
    .object({
      conversations: z.boolean(),
      botConfig: z.boolean(),
      items: z.boolean(),
      projects: z.boolean()
    })
    .strict()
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

function payloadChunkParamsSchema() {
  return z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      requestId: z.string().min(1).max(128),
      chunkIndex: z.number().int().nonnegative().max(1_000_000),
      offset: z.number().int().nonnegative(),
      totalBytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      data: z.string().max(BOT_SYNC_PAYLOAD_CHUNK_BASE64_MAX),
      final: z.boolean()
    })
    .strict()
}

export const BotSyncPushChunkParams = lazyZodSchema(payloadChunkParamsSchema)
export type BotSyncPushChunkParams = z.infer<typeof BotSyncPushChunkParams>

export const BotSyncProjectBeginChunkParams = lazyZodSchema(payloadChunkParamsSchema)
export type BotSyncProjectBeginChunkParams = z.infer<typeof BotSyncProjectBeginChunkParams>

export const BotSyncPackageBeginParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      requestId: z.string().min(1).max(128),
      dryRun: z.boolean(),
      totalBytes: z.number().int().positive().max(BOT_SYNC_PACKAGE_MAX_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      target: z.object({ botId: z.string().min(1).max(256), createIfMissing: z.boolean() }).strict()
    })
    .strict()
)
export type BotSyncPackageBeginParams = z.infer<typeof BotSyncPackageBeginParams>

export const BotSyncPackageBeginResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      chunkBytes: z.number().int().positive()
    })
    .strict()
)
export type BotSyncPackageBeginResult = z.infer<typeof BotSyncPackageBeginResultSchema>

export const BotSyncPackageChunkParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      requestId: z.string().min(1).max(128),
      chunkIndex: z.number().int().nonnegative().max(1_000_000),
      offset: z.number().int().nonnegative(),
      totalBytes: z.number().int().positive().max(BOT_SYNC_PACKAGE_MAX_BYTES),
      sha256: z.string().regex(/^[0-9a-f]{64}$/u),
      data: z.string().max(BOT_SYNC_PACKAGE_CHUNK_BASE64_MAX),
      final: z.boolean()
    })
    .strict()
)
export type BotSyncPackageChunkParams = z.infer<typeof BotSyncPackageChunkParams>

export const BotSyncRequestParams = lazyZodSchema(() =>
  z
    .object({
      sourceBotId: z.string().min(1).max(256),
      environmentId: z.string().min(1).max(256),
      targetBotId: z.string().min(1).max(256),
      createIfMissing: z.boolean(),
      scopes: BotSyncScopesSchema,
      targetDir: z.string().max(2000).optional()
    })
    .strict()
)
export type BotSyncRequest = z.infer<typeof BotSyncRequestParams>

export const BotSyncTargetDirInfoParams = lazyZodSchema(() =>
  z.object({ environmentId: z.string().min(1).max(256) }).strict()
)
export type BotSyncTargetDirInfoParams = z.infer<typeof BotSyncTargetDirInfoParams>
export type BotSyncTargetDirInfo = { defaultDir: string; rememberedDir: string | null }

export const BotSyncCountSchema = lazyZodSchema(() =>
  z
    .object({ added: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() })
    .strict()
)
export type BotSyncCount = z.infer<typeof BotSyncCountSchema>

export const BotSyncBytesSchema = lazyZodSchema(() =>
  z
    .object({ added: z.number().int().nonnegative(), skipped: z.number().int().nonnegative() })
    .strict()
)
export type BotSyncBytes = z.infer<typeof BotSyncBytesSchema>

export const BotSyncStatsSchema = lazyZodSchema(() =>
  z
    .object({
      sessions: BotSyncCountSchema,
      messages: BotSyncCountSchema,
      files: BotSyncCountSchema,
      config: BotSyncCountSchema,
      items: BotSyncCountSchema,
      projects: BotSyncCountSchema,
      workspaces: BotSyncCountSchema,
      projectDirs: BotSyncCountSchema,
      projectFiles: BotSyncCountSchema,
      projectBytes: BotSyncBytesSchema
    })
    .strict()
)
export type BotSyncStats = z.infer<typeof BotSyncStatsSchema>

export const BotSyncProjectEntryKindSchema = z.enum(['project', 'workspace'])
export type BotSyncProjectEntryKind = z.infer<typeof BotSyncProjectEntryKindSchema>

export const BotSyncProjectEntrySchema = lazyZodSchema(() =>
  z
    .object({
      key: z.string().min(1).max(200),
      kind: BotSyncProjectEntryKindSchema,
      sourceId: z.string().min(1).max(256),
      name: z.string().min(1).max(200),
      relativeDir: z.string().min(1).max(300),
      sourceProjectId: z.string().min(1).max(256).optional(),
      sourceProjectName: z.string().min(1).max(200).optional(),
      sourceProjectBadgeColor: z.string().max(64).optional(),
      sourceProjectRepoIcon: z.unknown().optional(),
      sourceProjectMultiRepo: z.boolean().optional(),
      projectRelativeDir: z.string().min(1).max(1000).optional(),
      directories: z.array(z.string().min(1).max(1024)).max(BOT_SYNC_MAX_PROJECT_DIRS).optional(),
      repoKind: z.enum(['git', 'folder']).optional(),
      badgeColor: z.string().max(64).optional(),
      repoIcon: z.unknown().optional(),
      projectGroupName: z.string().max(200).optional(),
      botOwnerHow: z.enum(['created', 'handed-over']).optional(),
      createdWithAgent: z.string().max(64).optional()
    })
    .strict()
)
export type BotSyncProjectEntry = z.infer<typeof BotSyncProjectEntrySchema>

export const BotSyncProjectFileRefSchema = lazyZodSchema(() =>
  z
    .object({
      relativePath: z.string().min(1).max(1024),
      size: z.number().int().nonnegative().max(1_099_511_627_776)
    })
    .strict()
)
export type BotSyncProjectFileRef = z.infer<typeof BotSyncProjectFileRefSchema>

export const BotSyncProjectBeginParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      targetRoot: z.string().min(1).max(2000),
      dryRun: z.boolean(),
      sourceKey: z.string().min(1).max(200),
      source: z
        .object({ botId: z.string().min(1).max(256), botName: z.string().max(200) })
        .strict(),
      target: z
        .object({ botId: z.string().min(1).max(256), createIfMissing: z.boolean() })
        .strict(),
      entries: z.array(BotSyncProjectEntrySchema).max(BOT_SYNC_MAX_PROJECTS)
    })
    .strict()
)
export type BotSyncProjectBeginParams = z.infer<typeof BotSyncProjectBeginParams>

export const BotSyncProjectBeginResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      dryRun: z.boolean(),
      targetRoot: z.string().min(1).max(2000),
      entries: z
        .array(
          z
            .object({
              key: z.string().max(200),
              kind: BotSyncProjectEntryKindSchema,
              targetPath: z.string().max(2000),
              status: z.enum(['added', 'existing'])
            })
            .strict()
        )
        .max(BOT_SYNC_MAX_PROJECTS),
      projectMappings: z
        .array(
          z
            .object({
              sourceProjectId: z.string().max(256),
              targetProjectId: z.string().max(256)
            })
            .strict()
        )
        .max(BOT_SYNC_MAX_PROJECTS),
      stats: z
        .object({
          projects: BotSyncCountSchema,
          workspaces: BotSyncCountSchema,
          projectDirs: BotSyncCountSchema
        })
        .strict(),
      conflicts: z.array(z.string().max(300)).max(BOT_SYNC_MAX_CONFLICTS)
    })
    .strict()
)
export type BotSyncProjectBeginResult = z.infer<typeof BotSyncProjectBeginResultSchema>

export const BotSyncProjectFilesParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      targetRoot: z.string().min(1).max(2000),
      dryRun: z.boolean(),
      files: z.array(BotSyncProjectFileRefSchema).max(BOT_SYNC_PROJECT_FILES_PAGE_SIZE)
    })
    .strict()
)
export type BotSyncProjectFilesParams = z.infer<typeof BotSyncProjectFilesParams>

export const BotSyncProjectFilesResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      missing: z.array(z.number().int().nonnegative()).max(BOT_SYNC_PROJECT_FILES_PAGE_SIZE),
      added: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      bytesAdded: z.number().int().nonnegative(),
      bytesSkipped: z.number().int().nonnegative(),
      conflicts: z.array(z.string().max(300)).max(BOT_SYNC_MAX_CONFLICTS)
    })
    .strict()
)
export type BotSyncProjectFilesResult = z.infer<typeof BotSyncProjectFilesResultSchema>

export const BotSyncProjectChunkParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      requestId: z.string().min(1).max(128),
      targetRoot: z.string().min(1).max(2000),
      relativePath: z.string().min(1).max(1024),
      chunkIndex: z.number().int().nonnegative().max(1_000_000),
      offset: z.number().int().nonnegative(),
      totalBytes: z.number().int().nonnegative(),
      data: z.string().max(BOT_SYNC_PROJECT_CHUNK_BASE64_MAX),
      final: z.boolean()
    })
    .strict()
)
export type BotSyncProjectChunkParams = z.infer<typeof BotSyncProjectChunkParams>

export const BotSyncProjectChunkResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      written: z.boolean(),
      skipped: z.boolean(),
      bytes: z.number().int().nonnegative(),
      reason: z.string().max(120).optional()
    })
    .strict()
)
export type BotSyncProjectChunkResult = z.infer<typeof BotSyncProjectChunkResultSchema>

export const BotSyncTargetInfoParams = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      sourceKey: z.string().min(1).max(200)
    })
    .strict()
)
export type BotSyncTargetInfoParams = z.infer<typeof BotSyncTargetInfoParams>

export const BotSyncTargetInfoResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      defaultDir: z.string().max(2000),
      rememberedDir: z.string().max(2000).nullable()
    })
    .strict()
)
export type BotSyncTargetInfoResult = z.infer<typeof BotSyncTargetInfoResultSchema>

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
      conflicts: z.array(z.string().max(300)).max(BOT_SYNC_MAX_CONFLICTS),
      projectRoot: z.string().max(2000).optional()
    })
    .strict()
)
export type BotSyncPushResult = z.infer<typeof BotSyncPushResultSchema>

export const BotSyncPushChunkResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      final: z.boolean(),
      result: BotSyncPushResultSchema.optional()
    })
    .strict()
)
export type BotSyncPushChunkResult = z.infer<typeof BotSyncPushChunkResultSchema>

export const BotSyncPackageChunkResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      final: z.boolean(),
      result: BotSyncPushResultSchema.optional()
    })
    .strict()
)
export type BotSyncPackageChunkResult = z.infer<typeof BotSyncPackageChunkResultSchema>

export const BotSyncProjectBeginChunkResultSchema = lazyZodSchema(() =>
  z
    .object({
      protocolVersion: z.literal(BOT_SYNC_PROTOCOL_VERSION),
      final: z.boolean(),
      result: BotSyncProjectBeginResultSchema.optional()
    })
    .strict()
)
export type BotSyncProjectBeginChunkResult = z.infer<typeof BotSyncProjectBeginChunkResultSchema>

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
    items: { added: 0, skipped: 0 },
    projects: { added: 0, skipped: 0 },
    workspaces: { added: 0, skipped: 0 },
    projectDirs: { added: 0, skipped: 0 },
    projectFiles: { added: 0, skipped: 0 },
    projectBytes: { added: 0, skipped: 0 }
  }
}
