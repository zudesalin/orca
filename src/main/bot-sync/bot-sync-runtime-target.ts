import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { botsRootFolder } from '../bots/workspaces/bot-home'
import { botItemsStoreFile } from '../bots/items/bot-items-input'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import {
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_METHOD,
  BOT_SYNC_PROJECT_CHUNK_METHOD,
  BOT_SYNC_PROJECT_FILES_METHOD,
  BOT_SYNC_PUSH_CHUNK_METHOD,
  BOT_SYNC_PUSH_METHOD,
  BOT_SYNC_TARGET_INFO_METHOD,
  BotSyncPackageBeginParams,
  BotSyncPackageChunkParams,
  BotSyncProjectBeginChunkParams,
  BotSyncProjectBeginParams,
  BotSyncProjectChunkParams,
  BotSyncProjectFilesParams,
  BotSyncPushChunkParams,
  BotSyncPushParams,
  BotSyncTargetInfoParams,
  type BotSyncPackageBeginResult,
  type BotSyncPackageChunkResult,
  type BotSyncProjectBeginChunkResult,
  type BotSyncPushChunkResult,
  type BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import { beginBotSyncPackage, receiveBotSyncPackageChunk } from './bot-sync-package-target'
import type { BotSyncPaths } from './bot-sync-source'
import type { BotSyncLocalTarget } from './bot-sync-source-transport'
import {
  beginBotSyncProjects,
  checkBotSyncProjectFiles,
  readBotSyncTargetInfo,
  receiveBotSyncProjectBeginChunk,
  receiveBotSyncProjectChunk,
  type BotSyncTargetProjectDeps
} from './bot-sync-projects-target'
import {
  applyBotSyncPackage,
  receiveBotSyncPushChunk,
  type BotSyncTargetDeps,
  type BotSyncTargetPaths
} from './bot-sync-target'

type RuntimeLike = {
  store?: RuntimeStore | null
  parts?: {
    host?: { store?: RuntimeStore | null }
  }
}

function profileDirectoryOf(store: RuntimeStore | null): string {
  return store?.getProfileStorageDirectory?.() ?? getProfileUserDataPath()
}

/** Journals, items, and the host identity live in the shared userData root, above per-profile folders. */
export function botSyncUserDataDirectory(): string {
  return getProfileUserDataPath()
}

function pathsFor(): BotSyncPaths {
  return {
    botsRoot: () => botsRootFolder(),
    agentSessionDbFile: () => join(botSyncUserDataDirectory(), 'agent-session-domain.db'),
    botItemsFile: () => botItemsStoreFile(botSyncUserDataDirectory())
  }
}

function runtimeStore(runtime: object): RuntimeStore | null {
  const like = runtime as RuntimeLike
  return like.parts?.host?.store ?? like.store ?? null
}

export function runtimeBotSyncTargetDeps(runtime: object): BotSyncTargetDeps {
  const store = runtimeStore(runtime)
  const paths: BotSyncTargetPaths = pathsFor()
  return { store, paths }
}

export function runtimeBotSyncProjectDeps(runtime: object): BotSyncTargetProjectDeps {
  const store = runtimeStore(runtime)
  return {
    store,
    profileDirectory: () => profileDirectoryOf(store),
    userDataDirectory: () => botSyncUserDataDirectory()
  }
}

export function runtimeBotSyncSourcePaths(runtime: object): {
  store: RuntimeStore | null
  paths: BotSyncPaths
} {
  const store = runtimeStore(runtime)
  return { store, paths: pathsFor() }
}

async function runTargetCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof BotSyncError) {
      throw new OrchestrationError(error.code, error.message, { effectsApplied: false })
    }
    throw error
  }
}

/** Target-side wire handler: runs the append-only merge locally and returns its statistics. */
export async function applyRuntimeBotSyncPush(
  runtime: object,
  params: BotSyncPushParams
): Promise<BotSyncPushResult> {
  return runTargetCall(() => applyBotSyncPackage(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPushChunk(
  runtime: object,
  params: BotSyncPushChunkParams
): Promise<BotSyncPushChunkResult> {
  return runTargetCall(() => receiveBotSyncPushChunk(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPackageBegin(
  runtime: object,
  params: BotSyncPackageBeginParams
): Promise<BotSyncPackageBeginResult> {
  return runTargetCall(() => beginBotSyncPackage(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPackageChunk(
  runtime: object,
  params: BotSyncPackageChunkParams
): Promise<BotSyncPackageChunkResult> {
  return runTargetCall(() => receiveBotSyncPackageChunk(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectBegin(
  runtime: object,
  params: BotSyncProjectBeginParams
) {
  return runTargetCall(() => beginBotSyncProjects(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectBeginChunk(
  runtime: object,
  params: BotSyncProjectBeginChunkParams
): Promise<BotSyncProjectBeginChunkResult> {
  return runTargetCall(() =>
    receiveBotSyncProjectBeginChunk(runtimeBotSyncProjectDeps(runtime), params)
  )
}

export async function applyRuntimeBotSyncProjectFiles(
  runtime: object,
  params: Parameters<typeof checkBotSyncProjectFiles>[1]
) {
  return runTargetCall(() => checkBotSyncProjectFiles(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectChunk(
  runtime: object,
  params: BotSyncProjectChunkParams
) {
  return runTargetCall(() => receiveBotSyncProjectChunk(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncTargetInfo(
  runtime: object,
  params: BotSyncTargetInfoParams
) {
  return runTargetCall(() => readBotSyncTargetInfo(runtimeBotSyncProjectDeps(runtime), params))
}

export function runtimeBotSyncLocalTarget(runtime: object): BotSyncLocalTarget {
  return {
    call: async (method, params) => {
      switch (method) {
        case BOT_SYNC_PACKAGE_BEGIN_METHOD:
          return await applyRuntimeBotSyncPackageBegin(
            runtime,
            BotSyncPackageBeginParams.parse(params)
          )
        case BOT_SYNC_PACKAGE_CHUNK_METHOD:
          return await applyRuntimeBotSyncPackageChunk(
            runtime,
            BotSyncPackageChunkParams.parse(params)
          )
        case BOT_SYNC_PUSH_METHOD:
          return await applyRuntimeBotSyncPush(runtime, BotSyncPushParams.parse(params))
        case BOT_SYNC_PUSH_CHUNK_METHOD:
          return await applyRuntimeBotSyncPushChunk(runtime, BotSyncPushChunkParams.parse(params))
        case BOT_SYNC_PROJECT_BEGIN_METHOD:
          return await applyRuntimeBotSyncProjectBegin(
            runtime,
            BotSyncProjectBeginParams.parse(params)
          )
        case BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD:
          return await applyRuntimeBotSyncProjectBeginChunk(
            runtime,
            BotSyncProjectBeginChunkParams.parse(params)
          )
        case BOT_SYNC_PROJECT_FILES_METHOD:
          return await applyRuntimeBotSyncProjectFiles(
            runtime,
            BotSyncProjectFilesParams.parse(params)
          )
        case BOT_SYNC_PROJECT_CHUNK_METHOD:
          return await applyRuntimeBotSyncProjectChunk(
            runtime,
            BotSyncProjectChunkParams.parse(params)
          )
        case BOT_SYNC_TARGET_INFO_METHOD:
          return await applyRuntimeBotSyncTargetInfo(runtime, BotSyncTargetInfoParams.parse(params))
        default:
          throw new OrchestrationError('method_not_found', `Unknown method: ${method}`)
      }
    }
  }
}
