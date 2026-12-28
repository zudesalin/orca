import type { AppState } from '@/store/types'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { isBotHome } from '../../../../../shared/bots/workspaces/bot-homes'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { BotWorkerHomeTarget } from './bot-worker-home-target'

/** A worker target for a Home folder and workspace the catalog already names, including workspaces without a bot stamp. */
export function explicitBotWorkerHomeTarget(
  state: AppState,
  workspaceKey: string,
  homeFolder: FolderWorkspace,
  executionHostId?: ExecutionHostId
): BotWorkerHomeTarget | null {
  if (!selectBotsEnabled(state) || workspaceKey === folderWorkspaceKey(homeFolder.id)) {
    return null
  }
  const isHome =
    readBots().some((bot) => isBotHome(homeFolder, bot)) ||
    readBotGroups().some((group) => isBotHome(homeFolder, group))
  if (!isHome) {
    return null
  }
  const parsed = parseWorkspaceKey(workspaceKey)
  if (parsed?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find((row) => row.id === parsed.folderWorkspaceId)
    if (!folder || folder.id === homeFolder.id) {
      return null
    }
    return {
      kind: 'folder',
      workspaceKey,
      folderWorkspace: folder,
      targetHostId: executionHostId ?? getFolderWorkspaceHostId(folder, state.projectGroups),
      homeFolder,
      label: folder.name || folder.folderPath || folder.id
    }
  }
  const worktree = state.getKnownWorktreeById(workspaceKey, executionHostId)
  if (!worktree) {
    return null
  }
  return {
    kind: 'worktree',
    workspaceKey,
    worktree,
    targetHostId: executionHostId ?? worktree.hostId,
    homeFolder,
    label: worktree.displayName || worktree.id
  }
}
