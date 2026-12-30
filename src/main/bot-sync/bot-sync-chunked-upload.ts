import { createHash } from 'node:crypto'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import { BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY } from '../../shared/bot-runtime-capabilities'
import {
  BOT_SYNC_PAYLOAD_CHUNK_BYTES,
  BOT_SYNC_PAYLOAD_CHUNK_RETRIES,
  BOT_SYNC_PAYLOAD_CHUNK_TIMEOUT_MS,
  BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_METHOD,
  BOT_SYNC_PROJECT_TIMEOUT_MS,
  BOT_SYNC_PROTOCOL_VERSION,
  BOT_SYNC_PUSH_CHUNK_METHOD,
  BOT_SYNC_PUSH_METHOD,
  BOT_SYNC_TIMEOUT_MS,
  BotSyncProjectBeginChunkParams,
  BotSyncProjectBeginChunkResultSchema,
  BotSyncProjectBeginResultSchema,
  BotSyncPushChunkParams,
  BotSyncPushChunkResultSchema,
  BotSyncPushResultSchema,
  type BotSyncProjectBeginParams,
  type BotSyncProjectBeginResult,
  type BotSyncPushParams,
  type BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import {
  callTarget,
  invalidResponse,
  isOfflineError,
  propagateError,
  targetUnsupportedError,
  type BotSyncSourceEnv
} from './bot-sync-source-transport'

function requiresChunkedWithoutSupport(env: BotSyncSourceEnv): boolean {
  return (
    env.targetCapabilities !== undefined &&
    !env.targetCapabilities.includes(BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY)
  )
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function serializeParams(params: unknown): Buffer {
  const serialized = JSON.stringify(params)
  if (serialized === undefined) {
    throw new BotSyncError('bot_sync_failed', 'The bot sync request could not be serialized.')
  }
  return Buffer.from(serialized, 'utf8')
}

type ChunkFields = {
  requestId: string
  chunkIndex: number
  offset: number
  totalBytes: number
  sha256: string
  data: string
  final: boolean
}

async function sendChunkedJson<TResult>(args: {
  env: BotSyncSourceEnv
  environmentId: string
  method: string
  timeoutMs: number
  requestId: string
  bytes: Buffer
  sha256: string
  buildParams: (chunk: ChunkFields) => unknown
  parseResult: (raw: unknown) => { final: boolean; result?: TResult }
}): Promise<TResult> {
  const chunkCount = Math.max(1, Math.ceil(args.bytes.length / BOT_SYNC_PAYLOAD_CHUNK_BYTES))
  let finalResult: TResult | undefined
  for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
    const offset = chunkIndex * BOT_SYNC_PAYLOAD_CHUNK_BYTES
    const length = Math.min(BOT_SYNC_PAYLOAD_CHUNK_BYTES, args.bytes.length - offset)
    const final = chunkIndex === chunkCount - 1
    const params = args.buildParams({
      requestId: args.requestId,
      chunkIndex,
      offset,
      totalBytes: args.bytes.length,
      sha256: args.sha256,
      data: args.bytes.subarray(offset, offset + length).toString('base64'),
      final
    })
    let lastError: unknown = null
    let raw: unknown = null
    for (let attempt = 0; attempt <= BOT_SYNC_PAYLOAD_CHUNK_RETRIES; attempt += 1) {
      try {
        raw = await args.env.orchestration.callOrchestrationWorkerServer(
          args.environmentId,
          args.method,
          params,
          args.timeoutMs
        )
        lastError = null
        break
      } catch (error) {
        lastError = error
        if (attempt >= BOT_SYNC_PAYLOAD_CHUNK_RETRIES || !isOfflineError(error)) {
          break
        }
        await sleep(50 * (attempt + 1))
      }
    }
    if (lastError !== null) {
      propagateError(lastError, args.env.targetVersion)
    }
    const parsed = args.parseResult(raw)
    if (!final) {
      if (parsed.final || parsed.result !== undefined) {
        invalidResponse()
      }
      continue
    }
    if (!parsed.final || parsed.result === undefined) {
      invalidResponse()
    }
    finalResult = parsed.result
  }
  if (finalResult === undefined) {
    invalidResponse()
  }
  return finalResult
}

function parsePushChunkResult(raw: unknown): {
  final: boolean
  result?: BotSyncPushResult
} {
  const parsed = BotSyncPushChunkResultSchema.safeParse(raw)
  if (!parsed.success) {
    invalidResponse()
  }
  return { final: parsed.data.final, result: parsed.data.result }
}

function parseProjectBeginChunkResult(raw: unknown): {
  final: boolean
  result?: BotSyncProjectBeginResult
} {
  const parsed = BotSyncProjectBeginChunkResultSchema.safeParse(raw)
  if (!parsed.success) {
    invalidResponse()
  }
  return { final: parsed.data.final, result: parsed.data.result }
}

export async function sendBotSyncPush(
  env: BotSyncSourceEnv,
  environmentId: string,
  requestId: string,
  params: BotSyncPushParams
): Promise<BotSyncPushResult> {
  const bytes = serializeParams(params)
  if (bytes.length <= PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    const raw = await callTarget(
      env,
      environmentId,
      BOT_SYNC_PUSH_METHOD,
      params,
      BOT_SYNC_TIMEOUT_MS
    )
    const parsed = BotSyncPushResultSchema.safeParse(raw)
    if (!parsed.success) {
      invalidResponse()
    }
    return parsed.data
  }
  if (requiresChunkedWithoutSupport(env)) {
    throw targetUnsupportedError(env.targetVersion)
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return sendChunkedJson<BotSyncPushResult>({
    env,
    environmentId,
    method: BOT_SYNC_PUSH_CHUNK_METHOD,
    timeoutMs: BOT_SYNC_PAYLOAD_CHUNK_TIMEOUT_MS,
    requestId,
    bytes,
    sha256,
    buildParams: (chunk) => BotSyncPushChunkParams.parse(chunkPayloadParams(chunk)),
    parseResult: parsePushChunkResult
  })
}

function chunkPayloadParams(chunk: ChunkFields) {
  return {
    protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
    requestId: chunk.requestId,
    chunkIndex: chunk.chunkIndex,
    offset: chunk.offset,
    totalBytes: chunk.totalBytes,
    sha256: chunk.sha256,
    data: chunk.data,
    final: chunk.final
  }
}

export async function sendBotSyncProjectBegin(
  env: BotSyncSourceEnv,
  environmentId: string,
  requestId: string,
  params: BotSyncProjectBeginParams
): Promise<BotSyncProjectBeginResult> {
  const bytes = serializeParams(params)
  if (bytes.length <= PAIRED_REQUEST_PARAMS_MAX_BYTES) {
    const raw = await callTarget(
      env,
      environmentId,
      BOT_SYNC_PROJECT_BEGIN_METHOD,
      params,
      BOT_SYNC_PROJECT_TIMEOUT_MS
    )
    const parsed = BotSyncProjectBeginResultSchema.safeParse(raw)
    if (!parsed.success) {
      invalidResponse()
    }
    return parsed.data
  }
  if (requiresChunkedWithoutSupport(env)) {
    throw targetUnsupportedError(env.targetVersion)
  }
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  return sendChunkedJson<BotSyncProjectBeginResult>({
    env,
    environmentId,
    method: BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
    timeoutMs: BOT_SYNC_PAYLOAD_CHUNK_TIMEOUT_MS,
    requestId,
    bytes,
    sha256,
    buildParams: (chunk) => BotSyncProjectBeginChunkParams.parse(chunkPayloadParams(chunk)),
    parseResult: parseProjectBeginChunkResult
  })
}
