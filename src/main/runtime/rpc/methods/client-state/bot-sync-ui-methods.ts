import { defineMethod } from '../../core'
import {
  BotSyncRequestParams,
  type BotSyncHostsResult,
  type BotSyncPushResult,
  type BotSyncRequest
} from '../../../../../shared/computer-sync/bot-sync-protocol'
import { listBotSyncHostsFromRuntime, pushBotSync } from '../../../../bot-sync/bot-sync-runtime'

async function runPush(
  runtime: Parameters<typeof pushBotSync>[0],
  params: BotSyncRequest,
  dryRun: boolean
): Promise<BotSyncPushResult> {
  return pushBotSync(runtime, params, dryRun)
}

export const BOT_SYNC_UI_METHODS = [
  defineMethod({
    name: 'botSync.hosts',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }): Promise<BotSyncHostsResult> =>
      listBotSyncHostsFromRuntime(runtime)
  }),
  defineMethod({
    name: 'botSync.preview',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncRequestParams,
    handler: async (params, { runtime }): Promise<BotSyncPushResult> => {
      const result = await runPush(runtime, params, true)
      return { ...result, dryRun: true }
    }
  }),
  defineMethod({
    name: 'botSync.push',
    callers: { phone: 'refused', teammate: 'refused' },
    permission: 'workspace',
    share: 'not-shared',
    params: BotSyncRequestParams,
    handler: async (params, { runtime }): Promise<BotSyncPushResult> => {
      const result = await runPush(runtime, params, false)
      return { ...result, dryRun: false }
    }
  })
]
