import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { readBotGroupsOnHost } from '@/lib/bot-group-catalog-snapshot'
import { readHostBots } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { botOfHomeWorkspace } from '../../../../shared/bots/workspaces/bot-homes'
import {
  workspaceIdentityOf,
  type WindowWorkspaceRef
} from '../../../../shared/window-ownership/window-claims'
import { claimWindowItem } from '@/lib/workspace/ownership/window-ownership-client'
import {
  formatBotClaimRefusal,
  moveFailedMessage
} from '@/runtime/window-ownership/window-ownership-toast-labels'

export async function handleMoveRemoteFolderToNewWindow(ref: WindowWorkspaceRef): Promise<void> {
  const ownerId =
    findBotByWorkspace(readHostBots(ref.hostId), ref.workspaceKey, ref.hostId)?.id ??
    botOfHomeWorkspace(readBotGroupsOnHost(ref.hostId) ?? [], ref.workspaceKey)?.id ??
    null
  const claim = ownerId
    ? ({
        kind: 'bot',
        hostId: ref.hostId,
        homeWorkspaceKey: ref.workspaceKey,
        botId: ownerId
      } as const)
    : ({ kind: 'workspace', hostId: ref.hostId, workspaceKey: ref.workspaceKey } as const)
  const workspaceIdentity = workspaceIdentityOf(ref.hostId, ref.workspaceKey)
  try {
    const result = await claimWindowItem(claim, 'new-window', { select: true })
    // commit_failed already emits ownership:moveFailed inside the commit rollback.
    if (!result.ok && result.code !== 'commit_failed') {
      toast.error(
        ownerId
          ? formatBotClaimRefusal(result.code)
          : moveFailedMessage({
              workspaces: [workspaceIdentity],
              targetWindowKey: '',
              reason: result.code
            })
      )
    }
  } catch {
    toast.error(
      ownerId
        ? translate('bots.windowMenu.failed', 'Could not open bot in a new window.')
        : moveFailedMessage({
            workspaces: [workspaceIdentity],
            targetWindowKey: '',
            reason: 'target_failed'
          })
    )
  }
}
