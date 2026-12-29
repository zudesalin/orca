import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { requireRuntimePairing } from './peer-mail-methods'
import { applyRuntimeBotSyncPush } from '../../../../../bot-sync/bot-sync-runtime'
import {
  BOT_SYNC_PUSH_METHOD,
  BotSyncPushParams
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
  })
]
