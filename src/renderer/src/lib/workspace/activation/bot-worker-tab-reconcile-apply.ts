import { useAppStore } from '@/store'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { OrchestrationWorkerWorkspaceState } from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import { isTabOwnedByThisWindow } from '../ownership/window-ownership-client'
import type { ActivityGroup, TabCandidate } from './bot-worker-tab-reconcile-candidates'
import { clearBotWorkerTabReopened, isBotWorkerTabReopened } from './bot-worker-tab-ledger'

export type ActivityWorkspaces = {
  states: Record<string, OrchestrationWorkerWorkspaceState>
  known: ReadonlySet<string>
}

export function readActivityWorkspaces(value: unknown): ActivityWorkspaces | null {
  if (typeof value !== 'object' || value === null || !('workspaces' in value)) {
    return null
  }
  const workspaces = value.workspaces
  if (typeof workspaces !== 'object' || workspaces === null || Array.isArray(workspaces)) {
    return null
  }
  const states: Record<string, OrchestrationWorkerWorkspaceState> = {}
  const known = new Set<string>()
  for (const [workspaceKey, state] of Object.entries(workspaces)) {
    known.add(workspaceKey)
    if (state === 'active' || state === 'settled') {
      states[workspaceKey] = state
    }
  }
  return { states, known }
}

function closeCandidate(candidate: TabCandidate): void {
  const current = useAppStore.getState()
  const tab = current.unifiedTabsByWorktree[candidate.homeKey]?.find(
    (entry) => entry.id === candidate.tabId
  )
  if (!tab || tab.contentType !== 'worktree' || tab.entityId !== candidate.workspaceKey) {
    return
  }
  if (!isTabOwnedByThisWindow(candidate.homeKey, candidate.tabId, candidate.homeHostId)) {
    return
  }
  if (isTabClosePending(candidate.tabId)) {
    return
  }
  if (isBotWorkerTabReopened(candidate.workspaceKey, candidate.homeKey, candidate.tabId)) {
    return
  }
  current.closeUnifiedTab(candidate.tabId, {
    preserveWorktreeSelection: true,
    recordInteraction: false,
    recordClose: 'cleanup'
  })
}

export function applyActivityResult(
  activity: ActivityWorkspaces,
  group: ActivityGroup,
  candidates: readonly TabCandidate[]
): void {
  const matchingByWorkspace = new Map<string, TabCandidate[]>()
  for (const candidate of candidates) {
    if (candidate.transportKey !== group.transportKey) {
      continue
    }
    const existing = matchingByWorkspace.get(candidate.workspaceKey)
    if (existing) {
      existing.push(candidate)
    } else {
      matchingByWorkspace.set(candidate.workspaceKey, [candidate])
    }
  }
  for (const [workspaceKey, matching] of matchingByWorkspace) {
    if (!activity.known.has(workspaceKey)) {
      // Why: the RPC omits workspaces with no dispatch rows; a live bot worker tab there has no run left to show.
      for (const candidate of matching) {
        closeCandidate(candidate)
      }
      continue
    }
    const state = activity.states[workspaceKey]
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
      closeCandidate(candidate)
    }
  }
}
