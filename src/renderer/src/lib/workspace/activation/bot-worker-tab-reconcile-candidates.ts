import type { AppState } from '@/store/types'
import { ipcOrRuntimeTargetForHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '../ownership/window-ownership-client'
import { resolveBotWorkerHome } from './bot-worker-home-target'
import { findBotWorkerTabLocation, rememberBotWorkerTabLocation } from './bot-worker-tab-ledger'

export type TabCandidate = {
  tabId: string
  homeKey: string
  homeHostId: ExecutionHostId
  workspaceKey: string
  transportKey: string
  target: RuntimeClientTarget
}

export type ActivityGroup = {
  transportKey: string
  target: RuntimeClientTarget
  workspaceKeys: Set<string>
}

export function transportKeyOf(target: RuntimeClientTarget): string {
  return target.kind === 'environment' ? `environment:${target.environmentId}` : 'local'
}

function resolveCandidateTarget(
  state: AppState,
  workspaceKey: string,
  preferredHostId?: ExecutionHostId
) {
  const hints: (ExecutionHostId | undefined)[] = []
  if (parseWorkspaceKey(workspaceKey)?.type === 'folder') {
    hints.push(undefined)
  } else {
    if (preferredHostId) {
      hints.push(preferredHostId)
    }
    for (const worktree of getIndexedAllWorktrees(selectWorktreesByRepo(state))) {
      if (worktree.id === workspaceKey) {
        const hostId = worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
        if (!hints.includes(hostId)) {
          hints.push(hostId)
        }
      }
    }
    if (!hints.includes(undefined)) {
      hints.push(undefined)
    }
  }
  for (const hint of hints) {
    const target = resolveBotWorkerHome(state, workspaceKey, hint)
    if (target) {
      return target
    }
  }
  return null
}

export function collectBotWorkerTabCandidates(state: AppState): TabCandidate[] {
  const snapshot = getWindowOwnershipSnapshot()
  const homeFolders = new Map<string, AppState['folderWorkspaces'][number]>(
    selectFolderWorkspaces(state).map((folder) => [folderWorkspaceKey(folder.id), folder])
  )
  const candidates: TabCandidate[] = []
  for (const [homeKey, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    if (!tabs || tabs.length === 0) {
      continue
    }
    const homeFolder = homeFolders.get(homeKey)
    for (const tab of tabs) {
      if (tab.contentType !== 'worktree' || !tab.entityId || tab.entityId === homeKey) {
        continue
      }
      const workspaceKey = tab.entityId
      const location = findBotWorkerTabLocation(workspaceKey, homeKey)
      const homeHostId = homeFolder
        ? getRepoExecutionHostId(homeFolder)
        : (location?.homeHostId ?? tab.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
      if (!isTabOwnedByThisWindow(homeKey, tab.id, homeHostId, snapshot)) {
        continue
      }
      const resolved = resolveCandidateTarget(state, workspaceKey, location?.targetHostId)
      let targetHostId: ExecutionHostId
      if (resolved) {
        if (folderWorkspaceKey(resolved.homeFolder.id) !== homeKey) {
          continue
        }
        targetHostId = resolved.targetHostId ?? LOCAL_EXECUTION_HOST_ID
        rememberBotWorkerTabLocation({ workspaceKey, homeKey, homeHostId, targetHostId })
      } else if (location) {
        // The worktree row is gone (deleted/archived) but the tab still sits in its remembered bot Home.
        targetHostId = location.targetHostId
      } else {
        continue
      }
      const target = ipcOrRuntimeTargetForHostId(targetHostId)
      if (!target) {
        continue
      }
      candidates.push({
        tabId: tab.id,
        homeKey,
        homeHostId,
        workspaceKey,
        transportKey: transportKeyOf(target),
        target
      })
    }
  }
  return candidates
}
