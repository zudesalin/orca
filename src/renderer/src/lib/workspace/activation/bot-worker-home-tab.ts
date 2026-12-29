import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { isBotHome } from '../../../../../shared/bots/workspaces/bot-homes'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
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
import { routeBotOpen } from '../ownership/route-bot-open'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import { isEntityOpenPending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { newGroupSplitOf } from '@/runtime/workspace-layout/commands/layout-owner-new-group-split'
import type { WorkspaceActivationOutcome } from './worktree-activation-outcome'
import {
  resolveBotWorkerHome,
  type ActivateHomeFolder,
  type BotWorkerHomeTarget,
  type EmbeddedBotWorkerOptions
} from './bot-worker-home-target'
import { ensureEmbeddedWorkerSurface } from './bot-worker-home-surface'
import { markBotWorkerTabReopened, rememberBotWorkerTabLocation } from './bot-worker-tab-ledger'
import { scheduleBotWorkerTabReconcile } from './bot-worker-tab-reconcile'

export { resolveBotWorkerHome } from './bot-worker-home-target'

export function findHomeWorktreeTab(state: AppState, homeKey: string, workspaceKey: string) {
  return state.unifiedTabsByWorktree[homeKey]?.find(
    (tab) => tab.contentType === 'worktree' && tab.entityId === workspaceKey
  )
}

function findHomeTabById(state: AppState, homeKey: string, tabId: string) {
  return state.unifiedTabsByWorktree[homeKey]?.find((tab) => tab.id === tabId)
}

/** Repairs a worker tab the frame drew without its label, which would leave a blank tab. */
function repairHomeWorktreeTabLabel(homeKey: string, tabId: string, label: string): void {
  const state = useAppStore.getState()
  const tab = findHomeTabById(state, homeKey, tabId)
  if (!tab || tab.contentType !== 'worktree' || tab.label.trim().length > 0 || !label.trim()) {
    return
  }
  state.setTabLabel(tabId, label)
}

function showHomeWorktreeTab(homeKey: string, tabId: string, homeHostId: ExecutionHostId): boolean {
  const state = useAppStore.getState()
  if (!findHomeTabById(state, homeKey, tabId)) {
    return false
  }
  const groupId = state.getTab(tabId)?.groupId
  if (groupId) {
    state.focusGroup(homeKey, groupId)
  } else if (
    !isTabOwnedByThisWindow(homeKey, tabId, homeHostId) &&
    selectInOwnerWindow(workspaceRefForRenderer(homeKey, homeHostId), tabId)
  ) {
    return true
  }
  state.activateTab(tabId, { worktreeId: homeKey })
  state.setActiveTabType('agent-session', homeKey)
  return true
}

export type OpenBotWorkerInHomeTabOptions = EmbeddedBotWorkerOptions & {
  /** Opened by the worktree catalog refresh rather than by the user; reaped once its worker settles. */
  autoOpened?: boolean
  /** Leave an already-open tab's selection alone (background catalogue sync). */
  activateExisting?: boolean
  /** Background sync: add or repair the tab without selecting it, activating its Home, or touching focus/recency. */
  background?: boolean
}

function routeBotWorkerTabToHomeOwner(
  target: BotWorkerHomeTarget,
  opts: OpenBotWorkerInHomeTabOptions | undefined
): boolean {
  const homeHostId = getRepoExecutionHostId(target.homeFolder)
  const owner =
    readBots().find((bot) => isBotHome(target.homeFolder, bot)) ??
    readBotGroups().find((group) => isBotHome(target.homeFolder, group))
  if (!owner) {
    return false
  }
  const targetHostId = opts?.executionHostId ?? target.targetHostId
  return routeBotOpen(
    { id: owner.id, hostId: homeHostId, folderWorkspaceId: owner.folderWorkspaceId },
    {
      kind: 'workerTab',
      workspaceKey: target.workspaceKey,
      ...(targetHostId && targetHostId !== homeHostId ? { executionHostId: targetHostId } : {})
    }
  )
}

/** Opens a bot worker's worktree tab beside its Home chat; null keeps normal page activation or owner routing. */
export function openBotWorkerHomeTargetInHome(
  target: BotWorkerHomeTarget,
  opts: OpenBotWorkerInHomeTabOptions | undefined,
  activateHome: ActivateHomeFolder
): WorkspaceActivationOutcome | null {
  const background = opts?.background === true
  const homeKey = folderWorkspaceKey(target.homeFolder.id)
  const homeHostId = getRepoExecutionHostId(target.homeFolder)
  if (!isWorkspaceOwnedByThisWindow(homeKey, homeHostId)) {
    if (!background) {
      routeBotWorkerTabToHomeOwner(target, opts)
    }
    return null
  }
  if (
    opts?.fromOwnerRouting !== true &&
    !isWorkspaceOwnedByThisWindow(target.workspaceKey, target.targetHostId)
  ) {
    return null
  }

  if (!background) {
    const homeOutcome = activateHome(target.homeFolder.id, {
      executionHostId: homeHostId,
      revealInSidebar: false,
      providesInitialSurface: true,
      fromOwnerRouting: true
    })
    if ('refused' in homeOutcome) {
      return homeOutcome.refused.reason === 'workspace-missing' ? null : homeOutcome
    }
  }

  const location = {
    workspaceKey: target.workspaceKey,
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
  const label = target.label.trim() || target.workspaceKey

  const surface = background
    ? { primaryTabId: null }
    : ensureEmbeddedWorkerSurface(useAppStore.getState(), target, homeKey, opts)
  const postState = useAppStore.getState()
  const existing = findHomeWorktreeTab(postState, homeKey, target.workspaceKey)
  if (existing) {
    repairHomeWorktreeTabLabel(homeKey, existing.id, label)
    rememberOpened(existing.id)
    if (!background && opts?.activateExisting !== false) {
      showHomeWorktreeTab(homeKey, existing.id, homeHostId)
    }
    scheduleBotWorkerTabReconcile()
    return { opened: surface }
  }
  if (isEntityOpenPending(homeKey, target.workspaceKey)) {
    return { opened: surface }
  }

  const drawHere = (tabId?: string): string => {
    const current = useAppStore.getState()
    const existingNow = findHomeWorktreeTab(current, homeKey, target.workspaceKey)
    if (existingNow) {
      return existingNow.id
    }
    const previousActiveByGroup = new Map(
      (current.groupsByWorktree[homeKey] ?? []).map((group) => [group.id, group.activeTabId])
    )
    const tab = current.createUnifiedTab(homeKey, 'worktree', {
      ...(tabId ? { id: tabId } : {}),
      entityId: target.workspaceKey,
      executionHostId: homeHostId,
      label,
      ...(background ? { activate: false, recordFocus: false, recordInteraction: false } : {})
    })
    // createUnifiedTab selects the first tab of an empty group; a background open keeps the view unchanged.
    const previousActive = previousActiveByGroup.get(tab.groupId)
    if (background && !previousActive) {
      useAppStore.setState((state) => {
        const groups = state.groupsByWorktree[homeKey]
        if (!groups) {
          return {}
        }
        return {
          groupsByWorktree: {
            ...state.groupsByWorktree,
            [homeKey]: groups.map((group) =>
              group.id === tab.groupId ? { ...group, activeTabId: previousActive ?? null } : group
            )
          }
        }
      })
    }
    const id = tab.id
    rememberOpened(id)
    return id
  }
  const revealTab = (tabId: string): void => {
    if (!background) {
      showHomeWorktreeTab(homeKey, tabId, homeHostId)
    }
  }
  const groupId =
    postState.activeGroupIdByWorktree[homeKey] ?? postState.ensureWorktreeRootGroup(homeKey)
  if (groupId) {
    const tabId = createBrowserUuid()
    const sent = openContentTabThroughLayoutOwner(postState, {
      worktreeId: homeKey,
      entityId: target.workspaceKey,
      command: {
        type: 'openWorktreeTab',
        tabId,
        targetWorkspaceId: target.workspaceKey,
        groupId,
        ...newGroupSplitOf(postState, homeKey, groupId, tabId)
      },
      facts: { label },
      shown: (shownId) => {
        const current = useAppStore.getState()
        // Main reuses its own tab id for a repeated open; the renderer may not have drawn that tab yet.
        let targetTabId = shownId
        if (!findHomeTabById(current, homeKey, shownId)) {
          const existingHere = findHomeWorktreeTab(current, homeKey, target.workspaceKey)
          targetTabId = existingHere ? existingHere.id : drawHere(shownId)
        }
        repairHomeWorktreeTabLabel(homeKey, targetTabId, label)
        rememberOpened(targetTabId)
        revealTab(targetTabId)
      },
      refused: () => {
        revealTab(drawHere())
      },
      drawHere: () => drawHere(tabId)
    })
    if (sent) {
      scheduleBotWorkerTabReconcile()
      return { opened: surface }
    }
  }
  revealTab(drawHere())
  scheduleBotWorkerTabReconcile()
  return { opened: surface }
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
  return openBotWorkerHomeTargetInHome(target, opts, activateHome)
}

/** The bot Home folder whose chat is `sessionId`, when that chat is open in this store. */
export function botHomeFolderOfChat(sessionId: string): BotWorkerHomeTarget['homeFolder'] | null {
  const state = useAppStore.getState()
  let homeKey: string | null = null
  for (const [worktreeId, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    if (tabs?.some((tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId)) {
      homeKey = worktreeId
      break
    }
  }
  if (!homeKey) {
    return null
  }
  const parsed = parseWorkspaceKey(homeKey)
  if (parsed?.type !== 'folder') {
    return null
  }
  const folder = selectFolderWorkspaces(state).find((row) => row.id === parsed.folderWorkspaceId)
  if (!folder) {
    return null
  }
  return readBots().some((bot) => isBotHome(folder, bot)) ||
    readBotGroups().some((group) => isBotHome(folder, group))
    ? folder
    : null
}
