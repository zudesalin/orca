import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BOT_SYNC_PACKAGE_CHUNK_BYTES,
  BotSyncPushResultSchema,
  type BotSyncPackageBeginParams,
  type BotSyncPackageBeginResult,
  type BotSyncPackageChunkParams,
  type BotSyncPackageChunkResult,
  type BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { BotSyncError } from './bot-sync-error'
import { readBotSyncPackageFile } from './bot-sync-package-file'
import { applyBotSyncPayload, type BotSyncTargetDeps } from './bot-sync-target'
import { isRecord } from './bot-sync-target-shared'

type StagedMeta = {
  protocolVersion: 1
  requestId: string
  dryRun: boolean
  totalBytes: number
  sha256: string
  target: { botId: string; createIfMissing: boolean }
}

function stagingDirectory(requestId: string): string {
  const runKey = createHash('sha256').update(requestId).digest('hex').slice(0, 32)
  return join(tmpdir(), 'orca-bot-sync-packages', runKey)
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as unknown
  } catch {
    return null
  }
}

async function readMeta(path: string): Promise<StagedMeta | null> {
  const raw = await readJson(path)
  if (!isRecord(raw)) {
    return null
  }
  const target = isRecord(raw.target) ? raw.target : null
  if (
    raw.protocolVersion !== 1 ||
    typeof raw.requestId !== 'string' ||
    typeof raw.dryRun !== 'boolean' ||
    typeof raw.totalBytes !== 'number' ||
    typeof raw.sha256 !== 'string' ||
    !target ||
    typeof target.botId !== 'string' ||
    typeof target.createIfMissing !== 'boolean'
  ) {
    return null
  }
  return {
    protocolVersion: 1,
    requestId: raw.requestId,
    dryRun: raw.dryRun,
    totalBytes: raw.totalBytes,
    sha256: raw.sha256,
    target: { botId: target.botId, createIfMissing: target.createIfMissing }
  }
}

async function readCachedResult(path: string, sha256: string): Promise<BotSyncPushResult | null> {
  const raw = await readJson(path)
  if (!isRecord(raw) || raw.sha256 !== sha256) {
    return null
  }
  const parsed = BotSyncPushResultSchema.safeParse(raw.result)
  return parsed.success ? parsed.data : null
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256')
  const stream = createReadStream(path)
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      hash.update(bytes)
    }
  } finally {
    stream.destroy()
  }
  return hash.digest('hex')
}

function requireTarget(deps: BotSyncTargetDeps, target: StagedMeta['target']): void {
  const store = deps.store
  const bots = store?.getBots?.() ?? []
  const existing = bots.find(
    (bot) => bot.id === target.botId && bot.hostId === LOCAL_EXECUTION_HOST_ID
  )
  if (!existing && !target.createIfMissing) {
    throw new BotSyncError(
      'target_bot_missing',
      'The target bot does not exist on the target computer.'
    )
  }
  if (!existing && !store?.saveBot) {
    throw new BotSyncError('target_store_unavailable', 'This computer cannot store bots.')
  }
}

export async function beginBotSyncPackage(
  deps: BotSyncTargetDeps,
  params: BotSyncPackageBeginParams
): Promise<BotSyncPackageBeginResult> {
  requireTarget(deps, params.target)
  const staging = stagingDirectory(params.requestId)
  await rm(staging, { recursive: true, force: true }).catch(() => undefined)
  await mkdir(staging, { recursive: true })
  const meta: StagedMeta = {
    protocolVersion: 1,
    requestId: params.requestId,
    dryRun: params.dryRun,
    totalBytes: params.totalBytes,
    sha256: params.sha256,
    target: { botId: params.target.botId, createIfMissing: params.target.createIfMissing }
  }
  await writeFile(join(staging, 'meta.json'), JSON.stringify(meta), 'utf8')
  return { protocolVersion: params.protocolVersion, chunkBytes: BOT_SYNC_PACKAGE_CHUNK_BYTES }
}

export async function receiveBotSyncPackageChunk(
  deps: BotSyncTargetDeps,
  params: BotSyncPackageChunkParams
): Promise<BotSyncPackageChunkResult> {
  const staging = stagingDirectory(params.requestId)
  const metaFile = join(staging, 'meta.json')
  const packageFile = join(staging, 'package.part')
  const resultFile = join(staging, 'result.json')
  if (params.final) {
    const cached = await readCachedResult(resultFile, params.sha256)
    if (cached) {
      return { protocolVersion: params.protocolVersion, final: true, result: cached }
    }
  }
  const meta = await readMeta(metaFile)
  if (
    !meta ||
    meta.requestId !== params.requestId ||
    meta.sha256 !== params.sha256 ||
    meta.totalBytes !== params.totalBytes
  ) {
    throw new BotSyncError(
      'bot_sync_failed',
      'The bot sync package was not started or did not match its request.'
    )
  }
  if (params.offset !== params.chunkIndex * BOT_SYNC_PACKAGE_CHUNK_BYTES) {
    throw new BotSyncError('bot_sync_failed', 'A bot sync package chunk arrived out of order.')
  }
  const data = Buffer.from(params.data, 'base64')
  if (params.offset >= params.totalBytes || params.offset + data.length > params.totalBytes) {
    throw new BotSyncError(
      'bot_sync_failed',
      'A bot sync package chunk exceeded its declared size.'
    )
  }
  if (!params.final) {
    if (
      data.length !== BOT_SYNC_PACKAGE_CHUNK_BYTES ||
      params.offset + data.length >= params.totalBytes
    ) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync package chunk had an unexpected size.')
    }
  } else if (data.length === 0 || params.offset + data.length !== params.totalBytes) {
    throw new BotSyncError('bot_sync_failed', 'A bot sync package ended with an unexpected size.')
  }
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(packageFile, params.chunkIndex === 0 ? 'w' : 'r+')
  } catch {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    throw new BotSyncError('bot_sync_failed', 'A bot sync package chunk could not be staged.')
  }
  try {
    if (params.chunkIndex === 0) {
      await handle.truncate(0)
    }
    let written = 0
    while (written < data.length) {
      const result = await handle.write(
        data,
        written,
        data.length - written,
        params.offset + written
      )
      if (result.bytesWritten <= 0) {
        throw new BotSyncError('bot_sync_failed', 'A bot sync package chunk could not be staged.')
      }
      written += result.bytesWritten
    }
  } finally {
    await handle.close()
  }
  if (!params.final) {
    return { protocolVersion: params.protocolVersion, final: false }
  }
  try {
    const info = await stat(packageFile)
    if (info.size !== params.totalBytes) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync package ended with an unexpected size.')
    }
    const digest = await sha256File(packageFile)
    if (digest !== params.sha256 || digest !== meta.sha256) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync package failed its integrity check.')
    }
    const payload = await readBotSyncPackageFile(packageFile)
    if (
      payload.target.botId !== meta.target.botId ||
      payload.target.createIfMissing !== meta.target.createIfMissing
    ) {
      throw new BotSyncError('bot_sync_failed', 'A bot sync package did not match its target.')
    }
    const result = await applyBotSyncPayload(deps, {
      protocolVersion: params.protocolVersion,
      dryRun: meta.dryRun,
      payload
    })
    await writeFile(resultFile, JSON.stringify({ sha256: params.sha256, result }), 'utf8')
    await rm(packageFile, { force: true }).catch(() => undefined)
    return { protocolVersion: params.protocolVersion, final: true, result }
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    throw error
  }
}
