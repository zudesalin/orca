import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { markBotWorkerTabDismissed } from './bot-worker-tab-ledger'

/** Whether this workspace key names a bot's or group's Home folder. */
export function isBotHomeWorkspaceKey(workspaceKey: string): boolean {
  return (
    readBots().some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceKey) ||
    readBotGroups().some((group) => folderWorkspaceKey(group.folderWorkspaceId) === workspaceKey)
  )
}

/** Marks a user-closed worker tab as dismissed so automatic opening leaves it closed. */
export function noteBotHomeTabClosed(
  tab: { contentType: string; entityId: string; executionHostId?: string },
  worktreeId: string,
  recordClose?: string
): void {
  if (
    tab.contentType === 'worktree' &&
    recordClose !== 'cleanup' &&
    isBotHomeWorkspaceKey(worktreeId)
  ) {
    markBotWorkerTabDismissed(
      tab.entityId,
      worktreeId,
      tab.executionHostId as ExecutionHostId | undefined
    )
  }
}
