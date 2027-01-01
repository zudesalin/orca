import { openOrchestrationWorker, revealWorkerPane } from '@/lib/open-orchestration-worker'
import { ensureBotWorkerTabInBotHome } from '@/lib/workspace/activation/bot-worker-chat-tab'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { botOpensAgentAt } from '@/lib/workspace/ownership/bot-member-limit'
import type { Bot } from '#shared/bot-types'
import type { BotWorkerRow } from '#shared/bots/work/bot-activity-model'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'

/** What a click on a bot's worker row opens, wherever the row is listed; null when nothing can.
 *  The bot's own host is where its workers' Dispatches live. */
export function botWorkerRowOpener(
  row: BotWorkerRow,
  bot: BotOnHost & Pick<Bot, 'shareViewer' | 'folderWorkspaceId'>,
  signal?: AbortSignal
): (() => boolean | Promise<boolean>) | null {
  const { worker, workspaceId } = row
  if (
    !botOpensAgentAt(
      bot,
      worker && { worktreeId: worker.worktreeId, sessionId: worker.chatSessionId }
    )
  ) {
    return null
  }
  const executionHostId =
    row.hostId ?? (bot.hostId !== LOCAL_EXECUTION_HOST_ID ? bot.hostId : undefined)
  const openHome = (): boolean => {
    if (!workspaceId || signal?.aborted) {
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
      botTarget(bot),
      signal
    )
    openHome()
    return opened
  }
}
