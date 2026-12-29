import { createHash } from 'node:crypto'
import { mkdir, open, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BOT_SYNC_PAYLOAD_CHUNK_BYTES } from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'

export type BotSyncChunkedJsonParams = {
  protocolVersion: 1
  requestId: string
  chunkIndex: number
  offset: number
  totalBytes: number
  sha256: string
  data: string
  final: boolean
}

export type BotSyncChunkedJsonResult<TResult> =
  | { protocolVersion: 1; final: false }
  | { protocolVersion: 1; final: true; result: TResult }

type CachedChunkResult = { sha256: string; result: unknown }

function stagingDirectory(kind: string, requestId: string): string {
  const runKey = createHash('sha256').update(requestId).digest('hex').slice(0, 32)
  return join(tmpdir(), 'orca-bot-sync-payloads', kind, runKey)
}

async function readCachedResult(path: string): Promise<CachedChunkResult | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('sha256' in parsed) ||
      !('result' in parsed) ||
      typeof parsed.sha256 !== 'string'
    ) {
      return null
    }
    return { sha256: parsed.sha256, result: parsed.result }
  } catch {
    return null
  }
}

export async function receiveBotSyncJsonChunk<TResult>(args: {
  kind: 'push' | 'project-begin'
  params: BotSyncChunkedJsonParams
  apply: (payload: unknown) => Promise<TResult>
}): Promise<BotSyncChunkedJsonResult<TResult>> {
  const { params } = args
  const staging = stagingDirectory(args.kind, params.requestId)
  const payloadFile = join(staging, 'payload.part')
  const resultFile = join(staging, 'result.json')
  if (params.final) {
    const cached = await readCachedResult(resultFile)
    if (cached) {
      if (cached.sha256 !== params.sha256) {
        throw new BotSyncError(
          'bot_sync_failed',
          'A bot sync payload request was reused with different content.'
        )
      }
      return {
        protocolVersion: params.protocolVersion,
        final: true,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cache file stores the result of this exact chunk handler.
        result: cached.result as TResult
      }
    }
  }
  if (params.totalBytes <= 0) {
    throw new BotSyncError('bot_sync_failed', 'A bot sync payload chunk was empty.')
  }
  if (params.offset !== params.chunkIndex * BOT_SYNC_PAYLOAD_CHUNK_BYTES) {
    throw new BotSyncError('bot_sync_failed', 'A bot sync payload chunk arrived out of order.')
  }
  const data = Buffer.from(params.data, 'base64')
  if (params.offset >= params.totalBytes || params.offset + data.length > params.totalBytes) {
    throw new BotSyncError(
      'bot_sync_failed',
      'A bot sync payload chunk exceeded its declared size.'
    )
  }
  if (!params.final) {
    if (
      data.length !== BOT_SYNC_PAYLOAD_CHUNK_BYTES ||
      params.offset + data.length >= params.totalBytes
    ) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync payload chunk had an unexpected size.')
    }
  } else if (data.length === 0 || params.offset + data.length !== params.totalBytes) {
    throw new BotSyncError('bot_sync_failed', 'A bot sync payload ended with an unexpected size.')
  }
  await mkdir(staging, { recursive: true })
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(payloadFile, params.chunkIndex === 0 ? 'w' : 'r+')
  } catch {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    throw new BotSyncError('bot_sync_failed', 'A bot sync payload chunk could not be staged.')
  }
  try {
    if (params.chunkIndex === 0) {
      await handle.truncate(0)
    }
    if (data.length > 0) {
      await handle.write(data, 0, data.length, params.offset)
    }
  } finally {
    await handle.close()
  }
  if (!params.final) {
    return { protocolVersion: params.protocolVersion, final: false }
  }
  try {
    const raw = await readFile(payloadFile)
    if (raw.length !== params.totalBytes) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync payload ended with an unexpected size.')
    }
    const digest = createHash('sha256').update(raw).digest('hex')
    if (digest !== params.sha256) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync payload failed its integrity check.')
    }
    let payload: unknown
    try {
      payload = JSON.parse(raw.toString('utf8'))
    } catch {
      throw new BotSyncError('bot_sync_failed', 'A bot sync payload was not valid JSON.')
    }
    const result = await args.apply(payload)
    await writeFile(resultFile, JSON.stringify({ sha256: params.sha256, result }), 'utf8').catch(
      () => undefined
    )
    await rm(payloadFile, { force: true }).catch(() => undefined)
    return { protocolVersion: params.protocolVersion, final: true, result }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
