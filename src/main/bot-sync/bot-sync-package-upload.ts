import { randomUUID } from 'node:crypto'
import { mkdir, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_BYTES,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_RETRIES,
  BOT_SYNC_PACKAGE_TIMEOUT_MS,
  BOT_SYNC_PROTOCOL_VERSION,
  BotSyncPackageBeginParams,
  BotSyncPackageBeginResultSchema,
  BotSyncPackageChunkParams,
  BotSyncPackageChunkResultSchema,
  type BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import { writeBotSyncPackageFile, type BotSyncPayload } from './bot-sync-package-file'
import {
  callTarget,
  invalidResponse,
  isOfflineError,
  propagateError,
  type BotSyncSourceEnv
} from './bot-sync-source-transport'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** Streams one package file to the target in raw 256 KiB chunks and returns the merge result. */
export async function sendBotSyncPackage(
  env: BotSyncSourceEnv,
  environmentId: string,
  requestId: string,
  input: { dryRun: boolean; payload: BotSyncPayload }
): Promise<BotSyncPushResult> {
  const dir = join(tmpdir(), 'orca-bot-sync-out', randomUUID())
  const packagePath = join(dir, 'payload.pkg')
  await mkdir(dir, { recursive: true })
  try {
    const written = await writeBotSyncPackageFile(packagePath, input.payload)
    const beginRaw = await callTarget(
      env,
      environmentId,
      BOT_SYNC_PACKAGE_BEGIN_METHOD,
      BotSyncPackageBeginParams.parse({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        requestId,
        dryRun: input.dryRun,
        totalBytes: written.totalBytes,
        sha256: written.sha256,
        target: input.payload.target
      }),
      BOT_SYNC_PACKAGE_TIMEOUT_MS
    )
    const begin = BotSyncPackageBeginResultSchema.safeParse(beginRaw)
    if (!begin.success || begin.data.chunkBytes !== BOT_SYNC_PACKAGE_CHUNK_BYTES) {
      invalidResponse()
    }
    const chunkCount = Math.max(1, Math.ceil(written.totalBytes / BOT_SYNC_PACKAGE_CHUNK_BYTES))
    const handle = await open(packagePath, 'r')
    let finalResult: BotSyncPushResult | undefined
    try {
      for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
        const offset = chunkIndex * BOT_SYNC_PACKAGE_CHUNK_BYTES
        const length = Math.min(BOT_SYNC_PACKAGE_CHUNK_BYTES, written.totalBytes - offset)
        const buffer = Buffer.alloc(length)
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        if (bytesRead !== length) {
          throw new BotSyncError(
            'bot_sync_failed',
            'The bot sync package could not be read while sending.'
          )
        }
        const final = chunkIndex === chunkCount - 1
        const params = BotSyncPackageChunkParams.parse({
          protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
          requestId,
          chunkIndex,
          offset,
          totalBytes: written.totalBytes,
          sha256: written.sha256,
          data: buffer.toString('base64'),
          final
        })
        let lastError: unknown = null
        let raw: unknown = null
        for (let attempt = 0; attempt <= BOT_SYNC_PACKAGE_CHUNK_RETRIES; attempt += 1) {
          try {
            raw = await env.orchestration.callOrchestrationWorkerServer(
              environmentId,
              BOT_SYNC_PACKAGE_CHUNK_METHOD,
              params,
              BOT_SYNC_PACKAGE_TIMEOUT_MS
            )
            lastError = null
            break
          } catch (error) {
            lastError = error
            if (attempt >= BOT_SYNC_PACKAGE_CHUNK_RETRIES || !isOfflineError(error)) {
              break
            }
            await sleep(50 * (attempt + 1))
          }
        }
        if (lastError !== null) {
          propagateError(lastError, env.targetVersion)
        }
        const parsed = BotSyncPackageChunkResultSchema.safeParse(raw)
        if (!parsed.success) {
          invalidResponse()
        }
        if (!final) {
          if (parsed.data.final || parsed.data.result !== undefined) {
            invalidResponse()
          }
          continue
        }
        if (!parsed.data.final || parsed.data.result === undefined) {
          invalidResponse()
        }
        finalResult = parsed.data.result
      }
    } finally {
      await handle.close()
    }
    if (finalResult === undefined) {
      invalidResponse()
    }
    return finalResult
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
