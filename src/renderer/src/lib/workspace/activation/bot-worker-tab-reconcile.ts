import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX,
  ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD
} from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import {
  hasWindowOwnershipSnapshotHydrated,
  subscribeWindowOwnershipSnapshot
} from '../ownership/window-ownership-client'
import { applyActivityResult, readActivityWorkspaces } from './bot-worker-tab-reconcile-apply'
import {
  collectBotWorkerTabCandidates,
  type ActivityGroup
} from './bot-worker-tab-reconcile-candidates'
import { reconcileMissingWorktreeTabs } from './missing-worktree-tab-reconcile'
import { reconcileActiveBotWorkerTabs } from './bot-worker-tab-reconcile-ensure'

const RECONCILE_DEBOUNCE_MS = 60

function hasOwnershipBridge(): boolean {
  return typeof window !== 'undefined' && typeof window.api?.ownership?.onChanged === 'function'
}

function canReconcile(): boolean {
  return !hasOwnershipBridge() || hasWindowOwnershipSnapshotHydrated()
}

async function reconcilePass(): Promise<void> {
  if (!canReconcile()) {
    return
  }
  reconcileMissingWorktreeTabs()
  await reconcileActiveBotWorkerTabs(() => !canReconcile())
  if (!canReconcile()) {
    return
  }
  const candidates = collectBotWorkerTabCandidates(useAppStore.getState())
  if (candidates.length === 0) {
    return
  }
  const groups = new Map<string, ActivityGroup>()
  for (const candidate of candidates) {
    const existing = groups.get(candidate.transportKey)
    if (existing) {
      existing.workspaceKeys.add(candidate.workspaceKey)
    } else {
      groups.set(candidate.transportKey, {
        transportKey: candidate.transportKey,
        target: candidate.target,
        workspaceKeys: new Set([candidate.workspaceKey])
      })
    }
  }
  for (const group of groups.values()) {
    if (!canReconcile()) {
      return
    }
    const workspaceKeys = [...group.workspaceKeys]
    for (
      let offset = 0;
      offset < workspaceKeys.length;
      offset += ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX
    ) {
      const chunk = workspaceKeys.slice(
        offset,
        offset + ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX
      )
      let response: unknown
      try {
        response = await callRuntimeRpc<unknown>(
          group.target,
          ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD,
          { workspaces: chunk },
          { suppressFeatureInteraction: true, background: true }
        )
      } catch {
        // An older or unreachable host leaves its tabs alone until it can report worker state.
        continue
      }
      if (!canReconcile()) {
        return
      }
      const workspaces = readActivityWorkspaces(response)
      if (workspaces) {
        applyActivityResult(workspaces, group, candidates)
      }
    }
  }
}

let inFlight: Promise<void> | null = null
let rerunRequested = false
let scheduledTimer: ReturnType<typeof setTimeout> | null = null
let installCount = 0

export async function reconcileBotWorkerTabs(): Promise<void> {
  if (inFlight) {
    rerunRequested = true
    return inFlight
  }
  const pass = reconcilePass().catch((error: unknown) => {
    console.warn('[bots] Failed to reconcile closed worker tabs:', error)
  })
  inFlight = pass
  try {
    await pass
  } finally {
    if (inFlight === pass) {
      inFlight = null
    }
    if (rerunRequested) {
      rerunRequested = false
      void reconcileBotWorkerTabs()
    }
  }
}

export function scheduleBotWorkerTabReconcile(): void {
  if (installCount === 0 || scheduledTimer !== null) {
    return
  }
  scheduledTimer = setTimeout(() => {
    scheduledTimer = null
    void reconcileBotWorkerTabs()
  }, RECONCILE_DEBOUNCE_MS)
}

function inputsChanged(state: AppState, previous: AppState): boolean {
  return (
    state.workspaceSessionReady !== previous.workspaceSessionReady ||
    state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
    selectFolderWorkspaces(state) !== selectFolderWorkspaces(previous) ||
    state.worktreesByRepo !== previous.worktreesByRepo ||
    state.detectedWorktreesByRepo !== previous.detectedWorktreesByRepo ||
    state.worktreeCatalogAuthorityByRepoHost !== previous.worktreeCatalogAuthorityByRepoHost ||
    state.folderWorkspaceCatalogByHost !== previous.folderWorkspaceCatalogByHost ||
    state.sshConnectionStates !== previous.sshConnectionStates ||
    state.projectGroups !== previous.projectGroups ||
    state.repos !== previous.repos ||
    state.settings !== previous.settings ||
    state.runtimeEnvironments !== previous.runtimeEnvironments ||
    state.runtimeStatusByEnvironmentId !== previous.runtimeStatusByEnvironmentId
  )
}

/** Reconciles open Home worker tabs when worker state, bots, ownership, or the worktree catalog changes. */
export function installBotWorkerTabReconcile(): () => void {
  installCount += 1
  // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- a non-rendering reconciler watches store slices without selecting one value.
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (inputsChanged(state, previous)) {
      scheduleBotWorkerTabReconcile()
    }
  })
  const stopBots = subscribeToBotChanges(() => scheduleBotWorkerTabReconcile())
  const stopBotsChanged = onBotsChanged(() => scheduleBotWorkerTabReconcile(), undefined, {
    kinds: ['workers']
  })
  const stopOwnership = subscribeWindowOwnershipSnapshot(() => scheduleBotWorkerTabReconcile())
  scheduleBotWorkerTabReconcile()
  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    installCount -= 1
    stopStore()
    stopBots()
    stopBotsChanged()
    stopOwnership()
    if (installCount === 0 && scheduledTimer !== null) {
      clearTimeout(scheduledTimer)
      scheduledTimer = null
    }
  }
}

export function _resetBotWorkerTabReconcileForTests(): void {
  if (scheduledTimer !== null) {
    clearTimeout(scheduledTimer)
    scheduledTimer = null
  }
  installCount = 0
  rerunRequested = false
  inFlight = null
}
