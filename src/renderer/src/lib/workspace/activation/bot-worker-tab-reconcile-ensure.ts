import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { getReachableRuntimeEnvironmentIds } from '@/app-shell/ipc-events/runtime-events/runtime-environment-subscription-selection'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ORCHESTRATION_BOT_WORKER_HOMES_METHOD } from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import {
  isTabOwnedByThisWindow,
  isWorkspaceOwnedByThisWindow
} from '../ownership/window-ownership-client'
import {
  isEntityOpenPending,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { activateAndRevealFolderWorkspaceWithOutcome } from './folder-workspace-activation'
import { setBotWorkerHomeHints } from './bot-worker-home-hints'
import { findHomeWorktreeTab, openBotWorkerHomeTargetInHome } from './bot-worker-home-tab'
import { explicitBotWorkerHomeTarget } from './bot-worker-home-target'
import {
  clearBotWorkerTabDismissedOutside,
  findBotWorkerTabLocation,
  forgetBotWorkerTabLocation,
  isBotWorkerTabDismissed,
  isBotWorkerTabReopened
} from './bot-worker-tab-ledger'

function discoveryTargets(state: AppState): RuntimeClientTarget[] {
  const targets: RuntimeClientTarget[] = [{ kind: 'local' }]
  for (const environmentId of getReachableRuntimeEnvironmentIds(state)) {
    targets.push({ kind: 'environment', environmentId })
  }
  return targets
}

export function readBotWorkerHomes(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || !('homes' in value)) {
    return null
  }
  const raw = value.homes
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null
  }
  const homes: Record<string, string> = {}
  for (const [workspaceKey, homeKey] of Object.entries(raw)) {
    if (workspaceKey.length > 0 && typeof homeKey === 'string' && homeKey.length > 0) {
      homes[workspaceKey] = homeKey
    }
  }
  return homes
}

type DiscoveredHomes = {
  hostId: ExecutionHostId
  homes: Record<string, string>
}

async function discoverWorkerHomes(
  targets: readonly RuntimeClientTarget[],
  isCancelled: () => boolean
): Promise<DiscoveredHomes[]> {
  const discovered: DiscoveredHomes[] = []
  for (const target of targets) {
    if (isCancelled()) {
      return discovered
    }
    let response: unknown
    try {
      response = await callRuntimeRpc<unknown>(
        target,
        ORCHESTRATION_BOT_WORKER_HOMES_METHOD,
        {},
        { suppressFeatureInteraction: true, background: true }
      )
    } catch {
      // An older or unreachable host keeps its previous hints until it can report.
      continue
    }
    if (isCancelled()) {
      return discovered
    }
    const homes = readBotWorkerHomes(response)
    if (!homes) {
      continue
    }
    const hostId = getRuntimeTargetHostId(target)
    setBotWorkerHomeHints(hostId, homes)
    discovered.push({ hostId, homes })
  }
  return discovered
}

function ensureWorkerTabInHome(
  workspaceKey: string,
  homeKey: string,
  homeHostId: ExecutionHostId
): void {
  const state = useAppStore.getState()
  const homeFolder = selectFolderWorkspaces(state).find(
    (folder) =>
      folderWorkspaceKey(folder.id) === homeKey && getRepoExecutionHostId(folder) === homeHostId
  )
  if (!homeFolder) {
    return
  }
  const target = explicitBotWorkerHomeTarget(state, workspaceKey, homeFolder, homeHostId)
  if (!target) {
    return
  }
  const existing = findHomeWorktreeTab(state, homeKey, workspaceKey)
  if (existing) {
    if (
      existing.label.trim().length === 0 &&
      target.label.trim().length > 0 &&
      isTabOwnedByThisWindow(homeKey, existing.id, homeHostId)
    ) {
      state.setTabLabel(existing.id, target.label)
    }
    return
  }
  if (!isWorkspaceOwnedByThisWindow(homeKey, homeHostId)) {
    return
  }
  if (!isWorkspaceOwnedByThisWindow(workspaceKey, target.targetHostId ?? homeHostId)) {
    return
  }
  if (isEntityOpenPending(homeKey, workspaceKey)) {
    return
  }
  if (isBotWorkerTabDismissed(workspaceKey, homeKey)) {
    return
  }
  openBotWorkerHomeTargetInHome(
    target,
    {
      providesInitialSurface: true,
      notifyHostRuntime: false,
      autoOpened: true,
      activateExisting: false,
      background: true
    },
    activateAndRevealFolderWorkspaceWithOutcome
  )
}

/** Closes auto-opened tabs this workspace has in other Homes, e.g. after a Dispatch's owner changed. */
function closeMisplacedWorkerTabs(workspaceKey: string, homeKey: string): void {
  const state = useAppStore.getState()
  const folders = selectFolderWorkspaces(state)
  for (const [tabHomeKey, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    if (!tabs || tabs.length === 0 || tabHomeKey === homeKey) {
      continue
    }
    for (const tab of tabs) {
      if (tab.contentType !== 'worktree' || tab.entityId !== workspaceKey) {
        continue
      }
      const location = findBotWorkerTabLocation(workspaceKey, tabHomeKey)
      if (!location || isBotWorkerTabReopened(workspaceKey, tabHomeKey, tab.id)) {
        continue
      }
      const folder = folders.find((row) => folderWorkspaceKey(row.id) === tabHomeKey)
      const tabHostId = folder ? getRepoExecutionHostId(folder) : location.homeHostId
      if (!isTabOwnedByThisWindow(tabHomeKey, tab.id, tabHostId) || isTabClosePending(tab.id)) {
        continue
      }
      state.closeUnifiedTab(tab.id, {
        preserveWorktreeSelection: true,
        recordInteraction: false,
        recordClose: 'cleanup'
      })
      forgetBotWorkerTabLocation(workspaceKey, tabHomeKey)
    }
  }
}

/** Opens or repairs Home tabs for every active worker a bot chat started, across reachable hosts. */
export async function reconcileActiveBotWorkerTabs(isCancelled: () => boolean): Promise<void> {
  const discovered = await discoverWorkerHomes(
    discoveryTargets(useAppStore.getState()),
    isCancelled
  )
  if (discovered.length === 0) {
    return
  }
  const activeWorkspaces = new Set<string>()
  for (const { homes } of discovered) {
    for (const workspaceKey of Object.keys(homes)) {
      activeWorkspaces.add(workspaceKey)
    }
  }
  const checkedHosts = new Set<ExecutionHostId>(discovered.map(({ hostId }) => hostId))
  clearBotWorkerTabDismissedOutside(activeWorkspaces, checkedHosts)
  if (isCancelled()) {
    return
  }
  for (const { hostId, homes } of discovered) {
    for (const [workspaceKey, homeKey] of Object.entries(homes)) {
      if (isCancelled()) {
        return
      }
      closeMisplacedWorkerTabs(workspaceKey, homeKey)
      ensureWorkerTabInHome(workspaceKey, homeKey, hostId)
    }
  }
}
