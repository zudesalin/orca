import type { Translate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  BotSyncHostsResult,
  BotSyncPushResult,
  BotSyncRequest,
  BotSyncTargetDirInfo
} from '../../../../../shared/computer-sync/bot-sync-protocol'

export async function listBotSyncHosts(): Promise<BotSyncHostsResult> {
  return await callRuntimeRpc<BotSyncHostsResult>({ kind: 'local' }, 'botSync.hosts')
}

export async function getBotSyncTargetInfo(environmentId: string): Promise<BotSyncTargetDirInfo> {
  return await callRuntimeRpc<BotSyncTargetDirInfo>({ kind: 'local' }, 'botSync.targetInfo', {
    environmentId
  })
}

export async function previewBotSync(request: BotSyncRequest): Promise<BotSyncPushResult> {
  return await callRuntimeRpc<BotSyncPushResult>({ kind: 'local' }, 'botSync.preview', request)
}

export async function pushBotSync(request: BotSyncRequest): Promise<BotSyncPushResult> {
  return await callRuntimeRpc<BotSyncPushResult>({ kind: 'local' }, 'botSync.push', request)
}

function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code?: unknown }).code ?? '')
  }
  return ''
}

export function botSyncErrorMessage(t: Translate, error: unknown): string {
  switch (errorCode(error)) {
    case 'bot_sync_target_offline':
      return t(
        'bots.sync.errors.targetOffline',
        'The target computer is offline or unreachable. Check its pairing and connection, then try again.'
      )
    case 'bot_sync_target_unpaired':
      return t(
        'bots.sync.errors.targetUnpaired',
        'That computer is not paired with this one. Pair both Orca computers, then try again.'
      )
    case 'target_bot_missing':
      return t(
        'bots.sync.errors.targetBotMissing',
        'The selected bot no longer exists on the target computer. Choose another target bot or create a new one.'
      )
    case 'source_bot_missing':
      return t('bots.sync.errors.sourceBotMissing', 'This bot no longer exists on this computer.')
    case 'source_bot_not_local':
      return t('bots.sync.errors.sourceBotNotLocal', 'Only bots on this computer can be synced.')
    case 'bot_sync_target_dir_invalid':
      return t(
        'bots.sync.errors.targetDirInvalid',
        'Choose an absolute folder on the target computer.'
      )
    case 'bot_sync_too_large':
      return t(
        'bots.sync.errors.tooLarge',
        'This bot is too large to sync in one pass. Choose fewer content types and try again.'
      )
    case 'bot_sync_unavailable':
      return t('bots.sync.errors.unavailable', 'Sync is unavailable on this computer.')
    default: {
      const message = error instanceof Error ? error.message : String(error ?? '')
      return t('bots.sync.errors.failed', 'The sync could not be completed. {{message}}', {
        message
      })
    }
  }
}
