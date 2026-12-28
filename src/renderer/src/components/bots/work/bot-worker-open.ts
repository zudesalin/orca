import { openOrchestrationWorker, revealWorkerPane } from '@/lib/open-orchestration-worker'
import { ensureBotWorkerTabInBotHome } from '@/lib/workspace/activation/bot-worker-chat-tab'
import type { BotWorkerRow } from '../../../../../shared/bots/work/bot-activity-model'
import type { BotHomeOwner } from '../../../../../shared/bots/workspaces/bot-homes'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** What a click on a bot's worker row opens, wherever the row is listed; null when nothing can.
 *  `target` is the host that runs the bot, where its workers' Dispatches live. */
export function botWorkerRowOpener(
  row: BotWorkerRow,
  target: RuntimeClientTarget,
  signal?: AbortSignal,
  bot?: BotHomeOwner
): (() => boolean | Promise<boolean>) | null {
  const { worker, workspaceId } = row
  const executionHostId =
    row.hostId ?? (bot && bot.hostId !== LOCAL_EXECUTION_HOST_ID ? bot.hostId : undefined)
  const openHome = (): boolean => {
    if (!bot || !workspaceId || signal?.aborted) {
      return false
    }
    return ensureBotWorkerTabInBotHome(
      bot,
      workspaceId,
      executionHostId ? { executionHostId } : undefined
    )
  }
  // A handed agent has no Dispatch to reopen; reveal its pane where it runs.
  if (!worker && !row.dispatchId) {
    if (!workspaceId) {
      return null
    }
    return () => {
      if (openHome()) {
        return true
      }
      return revealWorkerPane(workspaceId, row.paneKey, row.hostId)
    }
  }
  return async () => {
    if (signal?.aborted) {
      return false
    }
    openHome()
    const opened = await openOrchestrationWorker(
      worker ?? { ...row, worktreeId: workspaceId, chatSessionId: null },
      target,
      signal
    )
    openHome()
    return opened
  }
}
