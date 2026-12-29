import type { AppState } from '@/store/types'
import { useAppStore } from '@/store'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { activateAndRevealFolderWorkspaceWithOutcome } from './folder-workspace-activation'
import { openBotWorkerInHomeTab } from './bot-worker-home-tab'
import {
  installBotWorkerTabReconcile,
  scheduleBotWorkerTabReconcile
} from './bot-worker-tab-reconcile'

export function installBotWorkerTabLifecycle(
  unsubs: (() => void)[],
  disposeQueue: () => void
): void {
  unsubs.push(installBotWorkerTabReconcile(), disposeQueue)
}

/** Host-qualified identities visible before a refresh; null until the repo has loaded once. */
export type BotWorkerTabBaseline = { repoId: string; before: ReadonlySet<string> } | null

export function captureBotWorkerTabBaseline(repoId: string): BotWorkerTabBaseline {
  const state = useAppStore.getState()
  const worktrees = selectWorktreesByRepo(state)[repoId]
  if (worktrees === undefined) {
    return null
  }
  return {
    repoId,
    before: new Set(worktrees.map((worktree) => getWorktreeHostIdentity(worktree)))
  }
}

/** Opens the Home tabs of bot workers that appeared in a completed catalog refresh. */
export function openBotWorkerTabsAfterRefresh(
  baseline: BotWorkerTabBaseline,
  renamed?: { oldWorktreeId: string; newWorktreeId: string },
  executionHostId?: ExecutionHostId
): void {
  if (baseline) {
    openCreatedBotWorkerTabs({
      state: useAppStore.getState(),
      repoId: baseline.repoId,
      before: baseline.before,
      ...(renamed ? { renamed } : {}),
      ...(executionHostId ? { executionHostId } : {})
    })
  }
  scheduleBotWorkerTabReconcile()
}

export type OpenCreatedBotWorkerTabsArgs = {
  state: AppState
  repoId: string
  /** Host-qualified identities visible before the refresh. */
  before: ReadonlySet<string>
  renamed?: { oldWorktreeId: string; newWorktreeId: string }
  executionHostId?: ExecutionHostId
}

/** Opens a Home worktree tab for each bot-created worker that appeared in this refresh. */
export function openCreatedBotWorkerTabs({
  state,
  repoId,
  before,
  renamed,
  executionHostId
}: OpenCreatedBotWorkerTabsArgs): void {
  if (renamed) {
    return
  }
  for (const worktree of selectWorktreesByRepo(state)[repoId] ?? []) {
    if (before.has(getWorktreeHostIdentity(worktree))) {
      continue
    }
    if (worktree.botOwner?.how !== 'created') {
      continue
    }
    openBotWorkerInHomeTab(
      worktree.id,
      {
        ...(executionHostId ? { executionHostId } : {}),
        providesInitialSurface: true,
        fromOwnerRouting: true,
        notifyHostRuntime: false,
        autoOpened: true,
        activateExisting: false,
        background: true
      },
      activateAndRevealFolderWorkspaceWithOutcome
    )
  }
}
