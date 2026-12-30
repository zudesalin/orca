import { open } from 'node:fs/promises'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import {
  BOT_SYNC_MAX_CONFLICTS,
  BOT_SYNC_PROJECT_CHUNK_BYTES,
  BOT_SYNC_PROJECT_CHUNK_METHOD,
  BOT_SYNC_PROJECT_CHUNK_RETRIES,
  BOT_SYNC_PROJECT_FILES_METHOD,
  BOT_SYNC_PROJECT_FILES_PAGE_SIZE,
  BOT_SYNC_PROJECT_TIMEOUT_MS,
  BOT_SYNC_PROTOCOL_VERSION,
  BotSyncProjectChunkParams,
  BotSyncProjectChunkResultSchema,
  BotSyncProjectFilesParams,
  BotSyncProjectFilesResultSchema,
  type BotSyncProjectChunkResult,
  type BotSyncProjectFileRef,
  type BotSyncRequest,
  type BotSyncStats
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import type { BotSyncSourceProjectFile } from './bot-sync-projects'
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

async function uploadProjectFile(
  env: BotSyncSourceEnv,
  environmentId: string,
  requestId: string,
  targetRoot: string,
  file: BotSyncSourceProjectFile
): Promise<BotSyncProjectChunkResult> {
  const chunkCount = Math.max(1, Math.ceil(file.size / BOT_SYNC_PROJECT_CHUNK_BYTES))
  const handle = await open(file.sourcePath, 'r')
  let result: BotSyncProjectChunkResult | null = null
  try {
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex += 1) {
      const offset = chunkIndex * BOT_SYNC_PROJECT_CHUNK_BYTES
      const length = Math.min(BOT_SYNC_PROJECT_CHUNK_BYTES, file.size - offset)
      const buffer = Buffer.alloc(length)
      if (length > 0) {
        const { bytesRead } = await handle.read(buffer, 0, length, offset)
        if (bytesRead !== length) {
          throw new BotSyncError(
            'bot_sync_failed',
            `Could not read ${file.relativePath} while syncing.`
          )
        }
      }
      const params = BotSyncProjectChunkParams.parse({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        requestId,
        targetRoot,
        relativePath: file.relativePath,
        chunkIndex,
        offset,
        totalBytes: file.size,
        data: buffer.toString('base64'),
        final: chunkIndex === chunkCount - 1
      })
      let lastError: unknown = null
      let raw: unknown = null
      for (let attempt = 0; attempt <= BOT_SYNC_PROJECT_CHUNK_RETRIES; attempt += 1) {
        try {
          raw = await env.orchestration.callOrchestrationWorkerServer(
            environmentId,
            BOT_SYNC_PROJECT_CHUNK_METHOD,
            params,
            BOT_SYNC_PROJECT_TIMEOUT_MS
          )
          lastError = null
          break
        } catch (error) {
          lastError = error
          if (attempt >= BOT_SYNC_PROJECT_CHUNK_RETRIES || !isOfflineError(error)) {
            break
          }
          await sleep(50 * (attempt + 1))
        }
      }
      if (lastError !== null) {
        propagateError(lastError, env.targetVersion)
      }
      const parsed = BotSyncProjectChunkResultSchema.safeParse(raw)
      if (!parsed.success) {
        invalidResponse()
      }
      result = parsed.data
    }
  } finally {
    await handle.close()
  }
  return (
    result ?? {
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      written: false,
      skipped: true,
      bytes: 0,
      reason: 'no-chunks'
    }
  )
}

function buildProjectFilePage(
  targetRoot: string,
  dryRun: boolean,
  files: readonly BotSyncSourceProjectFile[],
  start: number
): { page: BotSyncSourceProjectFile[]; refs: BotSyncProjectFileRef[] } {
  const baseBytes =
    Buffer.byteLength(
      JSON.stringify({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        targetRoot,
        dryRun,
        files: []
      }),
      'utf8'
    ) - 2
  const page: BotSyncSourceProjectFile[] = []
  const refs: BotSyncProjectFileRef[] = []
  let bytes = baseBytes
  const limit = Math.min(files.length, start + BOT_SYNC_PROJECT_FILES_PAGE_SIZE)
  for (let index = start; index < limit; index += 1) {
    const file = files[index]!
    const ref: BotSyncProjectFileRef = { relativePath: file.relativePath, size: file.size }
    const added = Buffer.byteLength(JSON.stringify(ref), 'utf8') + (page.length > 0 ? 1 : 0)
    if (page.length > 0 && bytes + added > PAIRED_REQUEST_PARAMS_MAX_BYTES) {
      break
    }
    page.push(file)
    refs.push(ref)
    bytes += added
  }
  return { page, refs }
}

export async function syncProjectFiles(
  env: BotSyncSourceEnv,
  request: BotSyncRequest,
  requestId: string,
  targetRoot: string,
  files: readonly BotSyncSourceProjectFile[],
  dryRun: boolean,
  stats: BotSyncStats,
  conflicts: string[]
): Promise<void> {
  let start = 0
  while (start < files.length) {
    const { page, refs } = buildProjectFilePage(targetRoot, dryRun, files, start)
    start += page.length
    const raw = await callTarget(
      env,
      request.environmentId,
      BOT_SYNC_PROJECT_FILES_METHOD,
      BotSyncProjectFilesParams.parse({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        targetRoot,
        dryRun,
        files: refs
      }),
      BOT_SYNC_PROJECT_TIMEOUT_MS
    )
    const parsed = BotSyncProjectFilesResultSchema.safeParse(raw)
    if (!parsed.success) {
      invalidResponse()
    }
    const checked = parsed.data
    for (const conflict of checked.conflicts) {
      if (conflicts.length < BOT_SYNC_MAX_CONFLICTS) {
        conflicts.push(conflict)
      }
    }
    stats.projectFiles.skipped += checked.skipped
    stats.projectBytes.skipped += checked.bytesSkipped
    if (dryRun) {
      stats.projectFiles.added += checked.added
      stats.projectBytes.added += checked.bytesAdded
      continue
    }
    for (const index of checked.missing) {
      const file = page[index]
      if (!file) {
        continue
      }
      const uploaded = await uploadProjectFile(
        env,
        request.environmentId,
        requestId,
        targetRoot,
        file
      )
      if (uploaded.written) {
        stats.projectFiles.added += 1
        stats.projectBytes.added += uploaded.bytes
      } else {
        stats.projectFiles.skipped += 1
        stats.projectBytes.skipped += file.size
        if (conflicts.length < BOT_SYNC_MAX_CONFLICTS) {
          conflicts.push(`file:${file.relativePath} (${uploaded.reason ?? 'skipped'})`)
        }
      }
    }
  }
}
