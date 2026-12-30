import { join } from 'node:path'
import {
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_METHOD,
  BOT_SYNC_PROJECT_CHUNK_METHOD,
  BOT_SYNC_PROJECT_FILES_METHOD,
  BOT_SYNC_PROTOCOL_VERSION,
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
  BotSyncRequestParams,
  BotSyncTargetInfoParams,
  type BotSyncRequest
} from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY,
  BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import type { TestSyncStore } from '../computer-sync/computer-sync-test-fixture'
import {
  applyRuntimeBotSyncProjectBegin,
  applyRuntimeBotSyncProjectBeginChunk,
  applyRuntimeBotSyncProjectChunk,
  applyRuntimeBotSyncProjectFiles,
  applyRuntimeBotSyncTargetInfo,
  pushBotSyncFromEnv,
  type BotSyncSourceEnv
} from './bot-sync-runtime'
import { beginBotSyncPackage, receiveBotSyncPackageChunk } from './bot-sync-package-target'
import {
  applyBotSyncPackage,
  receiveBotSyncPushChunk,
  type BotSyncTargetDeps
} from './bot-sync-target'

export type WireCall = { selector: string; method: string; params: unknown }

export type WireFixture = {
  sourceDir: string
  targetDir: string
  targetRoot: string
  sourceStore: TestSyncStore
  targetStore: TestSyncStore
}

export function wireProjectSync(
  fx: WireFixture,
  hooks: { beforeCall?: (call: WireCall) => void | Promise<void> } = {}
) {
  const targetRuntime = { parts: { host: { store: fx.targetStore.store } } }
  const targetDeps: BotSyncTargetDeps = {
    store: fx.targetStore.store,
    paths: {
      botsRoot: () => join(fx.targetDir, 'bots'),
      agentSessionDbFile: () => join(fx.targetDir, 'agent-session-domain.db'),
      botItemsFile: () => join(fx.targetDir, 'bot-items.sqlite')
    }
  }
  const calls: WireCall[] = []
  const orchestration = {
    listOrchestrationWorkerServers: async () => [
      { environmentId: 'env-target', name: 'Target PC' }
    ],
    callOrchestrationWorkerServer: async (
      selector: string,
      method: string,
      params: unknown
    ): Promise<unknown> => {
      if (method === 'status.get') {
        return {
          runtimeId: 'target-runtime',
          appVersion: '1.4.317-local.test',
          capabilities: [
            BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY,
            BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY
          ],
          hostDescriptor: { installationId: 'remote-installation' }
        }
      }
      const call = { selector, method, params }
      calls.push(call)
      await hooks.beforeCall?.(call)
      let result: unknown
      if (method === BOT_SYNC_PUSH_METHOD) {
        result = await applyBotSyncPackage(targetDeps, BotSyncPushParams.parse(params))
      } else if (method === BOT_SYNC_PUSH_CHUNK_METHOD) {
        result = await receiveBotSyncPushChunk(targetDeps, BotSyncPushChunkParams.parse(params))
      } else if (method === BOT_SYNC_PACKAGE_BEGIN_METHOD) {
        result = await beginBotSyncPackage(targetDeps, BotSyncPackageBeginParams.parse(params))
      } else if (method === BOT_SYNC_PACKAGE_CHUNK_METHOD) {
        result = await receiveBotSyncPackageChunk(
          targetDeps,
          BotSyncPackageChunkParams.parse(params)
        )
      } else if (method === BOT_SYNC_PROJECT_BEGIN_METHOD) {
        result = await applyRuntimeBotSyncProjectBegin(
          targetRuntime,
          BotSyncProjectBeginParams.parse(params)
        )
      } else if (method === BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD) {
        result = await applyRuntimeBotSyncProjectBeginChunk(
          targetRuntime,
          BotSyncProjectBeginChunkParams.parse(params)
        )
      } else if (method === BOT_SYNC_PROJECT_FILES_METHOD) {
        result = await applyRuntimeBotSyncProjectFiles(
          targetRuntime,
          BotSyncProjectFilesParams.parse(params)
        )
      } else if (method === BOT_SYNC_PROJECT_CHUNK_METHOD) {
        result = await applyRuntimeBotSyncProjectChunk(
          targetRuntime,
          BotSyncProjectChunkParams.parse(params)
        )
      } else if (method === BOT_SYNC_TARGET_INFO_METHOD) {
        result = await applyRuntimeBotSyncTargetInfo(
          targetRuntime,
          BotSyncTargetInfoParams.parse(params)
        )
      } else {
        throw new Error(`Unexpected method ${method}`)
      }
      return JSON.parse(JSON.stringify(result))
    }
  }
  const env: BotSyncSourceEnv = {
    store: fx.sourceStore.store,
    paths: {
      botsRoot: () => join(fx.sourceDir, 'bots'),
      agentSessionDbFile: () => join(fx.sourceDir, 'agent-session-domain.db'),
      botItemsFile: () => join(fx.sourceDir, 'bot-items.sqlite')
    },
    orchestration
  }
  return { env, calls, orchestration, pushBotSyncFromEnv }
}

export function projectRequest(overrides: Partial<BotSyncRequest> = {}): BotSyncRequest {
  return BotSyncRequestParams.parse({
    sourceBotId: 'source-bot',
    environmentId: 'env-target',
    targetBotId: 'new-bot-1',
    createIfMissing: true,
    scopes: { conversations: true, botConfig: true, items: false, projects: true },
    ...overrides
  })
}

export { BOT_SYNC_PROTOCOL_VERSION, pushBotSyncFromEnv }
