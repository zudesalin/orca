import { applied, type Applied } from './workspace-layout-command-steps'
import type { CommandOf, LayoutContext } from '../workspace-layout-command-types'
import { contentTab, drawnTabOpen, withSendersGroup } from './workspace-layout-content-commands'
import type { LayoutTab, WorkspaceLayoutModel } from '../workspace-layout-model'
import { placeContentTab } from './workspace-layout-tab-commands'

/** One tab per embedded worktree target, in the group's home workspace: an open under another
 *  tab id focuses the target's shown tab instead of adding a second. */
export function openWorktreeTab(
  model: WorkspaceLayoutModel,
  command: CommandOf<'openWorktreeTab'>,
  context: LayoutContext
): Applied {
  const sameTarget = (tab: LayoutTab) =>
    tab.kind === 'worktree' && tab.entityId === command.targetWorkspaceId
  const drawn = drawnTabOpen(model, command.workspace, command.tabId, sameTarget)
  if (drawn) {
    return drawn
  }
  const shown = model.workspaces[command.workspace]?.tabs.find(
    (tab) => sameTarget(tab) && context.visibility?.tab(tab) !== false
  )
  if (shown) {
    return applied(model, { tabId: shown.id })
  }
  const tab = contentTab(context, {
    ...(command.tabId ? { id: command.tabId } : {}),
    ...(command.createdAt !== undefined ? { createdAt: command.createdAt } : {}),
    kind: 'worktree',
    entityId: command.targetWorkspaceId
  })
  const target = withSendersGroup(model, command.workspace, command.groupId)
  return applied(placeContentTab(target, command.workspace, tab, command, context).model, {
    tabId: tab.id
  })
}
