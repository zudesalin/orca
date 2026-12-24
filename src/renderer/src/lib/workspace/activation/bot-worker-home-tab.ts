import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow,
  selectInOwnerWindow,
  workspaceRefForRenderer
} from '../ownership/window-ownership-client'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import type { WorkspaceActivationOutcome } from './worktree-activation-outcome'
import {
  resolveBotWorkerHome,
  type ActivateHomeFolder,
  type EmbeddedBotWorkerOptions
} from './bot-worker-home-target'
import { ensureEmbeddedWorkerSurface } from './bot-worker-home-surface'
import { markBotWorkerTabReopened, rememberBotWorkerTabLocation } from './bot-worker-tab-ledger'
import { scheduleBotWorkerTabReconcile } from './bot-worker-tab-reconcile'

export { resolveBotWorkerHome } from './bot-worker-home-target'

function findHomeWorktreeTab(state: AppState, homeKey: string, workspaceKey: string) {
  return state.unifiedTabsByWorktree[homeKey]?.find(
    (tab) => tab.contentType === 'worktree' && tab.entityId === workspaceKey
  )
}

function showHomeWorktreeTab(homeKey: string, tabId: string, homeHostId: ExecutionHostId): void {
  const state = useAppStore.getState()
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(homeKey, groupId)
  } else if (
    !isTabOwnedByThisWindow(homeKey, tabId, homeHostId) &&
    selectInOwnerWindow(workspaceRefForRenderer(homeKey, homeHostId), tabId)
  ) {
    return
  }
  state.activateTab(tabId, { worktreeId: homeKey })
  state.setActiveTabType('agent-session', homeKey)
}

export type OpenBotWorkerInHomeTabOptions = EmbeddedBotWorkerOptions & {
  /** Opened by the worktree catalog refresh rather than by the user; reaped once its worker settles. */
  autoOpened?: boolean
}

/** Opens a bot/group worker beside its Home chat when this window owns both; null keeps the normal page activation. */
export function openBotWorkerInHomeTab(
  workspaceKey: string,
  opts: OpenBotWorkerInHomeTabOptions | undefined,
  activateHome: ActivateHomeFolder
): WorkspaceActivationOutcome | null {
  const state = useAppStore.getState()
  const target = resolveBotWorkerHome(state, workspaceKey, opts?.executionHostId)
  if (!target) {
    return null
  }
  const homeKey = folderWorkspaceKey(target.homeFolder.id)
  const homeHostId = getRepoExecutionHostId(target.homeFolder)
  if (!isWorkspaceOwnedByThisWindow(homeKey, homeHostId)) {
    return null
  }
  if (
    opts?.fromOwnerRouting !== true &&
    !isWorkspaceOwnedByThisWindow(workspaceKey, target.targetHostId)
  ) {
    return null
  }

  const homeOutcome = activateHome(target.homeFolder.id, {
    executionHostId: homeHostId,
    revealInSidebar: false,
    providesInitialSurface: true,
    fromOwnerRouting: true
  })
  if ('refused' in homeOutcome) {
    return homeOutcome.refused.reason === 'workspace-missing' ? null : homeOutcome
  }

  const location = {
    workspaceKey,
    homeKey,
    homeHostId,
    targetHostId: target.targetHostId ?? LOCAL_EXECUTION_HOST_ID
  }
  rememberBotWorkerTabLocation(location)
  const autoOpened = opts?.autoOpened === true
  const rememberOpened = (tabId: string): void => {
    if (!autoOpened) {
      markBotWorkerTabReopened(location, tabId)
    }
  }

  const surface = ensureEmbeddedWorkerSurface(useAppStore.getState(), target, homeKey, opts)
  const postState = useAppStore.getState()
  const existing = findHomeWorktreeTab(postState, homeKey, workspaceKey)
  if (existing) {
    rememberOpened(existing.id)
    showHomeWorktreeTab(homeKey, existing.id, homeHostId)
    scheduleBotWorkerTabReconcile()
    return { opened: surface }
  }

  const drawHere = (tabId?: string): string => {
    const id = postState.createUnifiedTab(homeKey, 'worktree', {
      ...(tabId ? { id: tabId } : {}),
      entityId: workspaceKey,
      executionHostId: homeHostId,
      label: target.label
    }).id
    rememberOpened(id)
    return id
  }
  const groupId =
    postState.activeGroupIdByWorktree[homeKey] ?? postState.ensureWorktreeRootGroup(homeKey)
  if (groupId) {
    const tabId = createBrowserUuid()
    const sent = openContentTabThroughLayoutOwner(postState, {
      worktreeId: homeKey,
      entityId: workspaceKey,
      command: {
        type: 'openWorktreeTab',
        tabId,
        targetWorkspaceId: workspaceKey,
        groupId,
        ...newGroupSplitOf(postState, homeKey, groupId, tabId)
      },
      facts: { label: target.label },
      shown: (shownId) => {
        rememberOpened(shownId)
        showHomeWorktreeTab(homeKey, shownId, homeHostId)
      },
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      scheduleBotWorkerTabReconcile()
      return { opened: surface }
    }
  }
  showHomeWorktreeTab(homeKey, drawHere(), homeHostId)
  scheduleBotWorkerTabReconcile()
  return { opened: surface }
}
