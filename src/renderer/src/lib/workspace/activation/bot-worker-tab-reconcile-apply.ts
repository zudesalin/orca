import { useAppStore } from '@/store'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { OrchestrationWorkerWorkspaceState } from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import { isTabOwnedByThisWindow } from '../ownership/window-ownership-client'
import type { ActivityGroup, TabCandidate } from './bot-worker-tab-reconcile-candidates'
import { clearBotWorkerTabReopened, isBotWorkerTabReopened } from './bot-worker-tab-ledger'

export function readActivityWorkspaces(
  value: unknown
): Record<string, OrchestrationWorkerWorkspaceState> | null {
  if (typeof value !== 'object' || value === null || !('workspaces' in value)) {
    return null
  }
  const workspaces = value.workspaces
  if (typeof workspaces !== 'object' || workspaces === null || Array.isArray(workspaces)) {
    return null
  }
  const states: Record<string, OrchestrationWorkerWorkspaceState> = {}
  for (const [workspaceKey, state] of Object.entries(workspaces)) {
    if (state === 'active' || state === 'settled') {
      states[workspaceKey] = state
    }
  }
  return states
}

export function applyActivityResult(
  workspaces: Readonly<Record<string, OrchestrationWorkerWorkspaceState>>,
  group: ActivityGroup,
  candidates: readonly TabCandidate[]
): void {
  for (const [workspaceKey, state] of Object.entries(workspaces)) {
    const matching = candidates.filter(
      (candidate) =>
        candidate.transportKey === group.transportKey && candidate.workspaceKey === workspaceKey
    )
    if (matching.length === 0) {
      continue
    }
    if (state === 'active') {
      for (const candidate of matching) {
        clearBotWorkerTabReopened(candidate.workspaceKey, candidate.homeKey)
      }
      continue
    }
    if (state !== 'settled') {
      continue
    }
    for (const candidate of matching) {
      const current = useAppStore.getState()
      const tab = current.unifiedTabsByWorktree[candidate.homeKey]?.find(
        (entry) => entry.id === candidate.tabId
      )
      if (!tab || tab.contentType !== 'worktree' || tab.entityId !== candidate.workspaceKey) {
        continue
      }
      if (!isTabOwnedByThisWindow(candidate.homeKey, candidate.tabId, candidate.homeHostId)) {
        continue
      }
      if (isTabClosePending(candidate.tabId)) {
        continue
      }
      if (isBotWorkerTabReopened(candidate.workspaceKey, candidate.homeKey, candidate.tabId)) {
        continue
      }
      current.closeUnifiedTab(candidate.tabId, {
        preserveWorktreeSelection: true,
        recordInteraction: false
      })
    }
  }
}
