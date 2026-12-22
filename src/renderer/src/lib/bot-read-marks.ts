import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../shared/folder-workspaces/folder-workspace-host-id'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { useAppStore } from '@/store'

/** Entering a bot's Home or room reads its persisted unread flag and acks its chat completions. */
export function markBotHomeRead(folderWorkspaceId: string, hostId: ExecutionHostId): void {
  const state = useAppStore.getState()
  if (
    !Array.isArray(state.folderWorkspaces) ||
    typeof state.setWorkspaceUnreadByUser !== 'function'
  ) {
    return
  }
  const groups = Array.isArray(state.projectGroups) ? state.projectGroups : []
  const unread = state.folderWorkspaces.some(
    (workspace) =>
      workspace.id === folderWorkspaceId &&
      getFolderWorkspaceHostId(workspace, groups) === hostId &&
      workspace.isUnread
  )
  if (unread) {
    state.setWorkspaceUnreadByUser(folderWorkspaceKey(folderWorkspaceId), false, hostId)
  }
}
