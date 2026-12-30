import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { requireRuntimePairing } from './peer-mail-methods'
import {
  applyRuntimeBotSyncPackageBegin,
  applyRuntimeBotSyncPackageChunk,
  applyRuntimeBotSyncProjectBegin,
  applyRuntimeBotSyncProjectBeginChunk,
  applyRuntimeBotSyncProjectChunk,
  applyRuntimeBotSyncProjectFiles,
  applyRuntimeBotSyncPush,
  applyRuntimeBotSyncPushChunk,
  applyRuntimeBotSyncTargetInfo
} from '../../../../../bot-sync/bot-sync-runtime'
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
  BotSyncTargetInfoParams
} from '../../../../../../shared/computer-sync/bot-sync-protocol'

/** One-way append-only single-bot sync from a paired computer; the receiver merges locally. */
export const ORCHESTRATION_BOT_SYNC_METHODS = [
  defineOrchestrationMethod({
    name: BOT_SYNC_PUSH_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncPushParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncPush(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PUSH_CHUNK_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncPushChunkParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncPushChunk(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PACKAGE_BEGIN_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncPackageBeginParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncPackageBegin(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PACKAGE_CHUNK_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncPackageChunkParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncPackageChunk(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PROJECT_BEGIN_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncProjectBeginParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncProjectBegin(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncProjectBeginChunkParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncProjectBeginChunk(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PROJECT_FILES_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncProjectFilesParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncProjectFiles(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_PROJECT_CHUNK_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncProjectChunkParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncProjectChunk(ctx.runtime, params)
    }
  }),
  defineOrchestrationMethod({
    name: BOT_SYNC_TARGET_INFO_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncTargetInfoParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return applyRuntimeBotSyncTargetInfo(ctx.runtime, params)
    }
  })
]
