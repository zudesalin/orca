import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { isTabClosePending } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { workspaceCatalogConfirmsAbsence } from '@/store/workspaces/catalog/workspace-catalog-absence'
import { worktreeCatalogConfirmsAbsence } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  getRepoIdFromWorktreeId,
  splitWorktreeId,
  worktreeIdsEqual
} from '../../../../../shared/worktree/id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getWindowOwnershipSnapshot,
  isTabOwnedByThisWindow
} from '../ownership/window-ownership-client'
import { findBotWorkerTabLocation, forgetBotWorkerTabLocation } from './bot-worker-tab-ledger'

type TargetIdentity =
  | { kind: 'folder'; folderId: string }
  | { kind: 'worktree'; worktreeId: string }

function hostOf(raw: string | null | undefined): ExecutionHostId | null {
  return parseExecutionHostId(raw)?.id ?? null
}

function worktreeRowFor(state: AppState, worktreeId: string) {
  return getIndexedAllWorktrees(selectWorktreesByRepo(state)).find((row) =>
    worktreeIdsEqual(row.id, worktreeId)
  )
}

function worktreeExists(state: AppState, worktreeId: string): boolean {
  if (worktreeRowFor(state, worktreeId)) {
    return true
  }
  for (const result of Object.values(selectDetectedWorktreesByRepo(state))) {
    if (result?.worktrees.some((row) => worktreeIdsEqual(row.id, worktreeId))) {
      return true
    }
  }
  return false
}

function folderExists(state: AppState, folderId: string): boolean {
  return selectFolderWorkspaces(state).some((folder) => folder.id === folderId)
}

function ownerHostIdFor(
  state: AppState,
  workspaceKey: string,
  tabHost: string | undefined
): ExecutionHostId {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state).find((row) => row.id === scope.folderWorkspaceId)
    if (folder) {
      return getFolderWorkspaceHostId(folder, state.projectGroups ?? [])
    }
  } else {
    const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
    const row = worktreeRowFor(state, worktreeId)
    if (row) {
      return row.hostId ?? LOCAL_EXECUTION_HOST_ID
    }
  }
  return hostOf(tabHost) ?? LOCAL_EXECUTION_HOST_ID
}

function targetIdentityOf(entityId: string): TargetIdentity | null {
  const scope = parseWorkspaceKey(entityId)
  if (scope?.type === 'folder') {
    return { kind: 'folder', folderId: scope.folderWorkspaceId }
  }
  if (scope?.type === 'worktree') {
    return { kind: 'worktree', worktreeId: scope.worktreeId }
  }
  // Why: Home worktree tabs store the raw repo::path key; bare ids cannot name a worktree safely.
  if (splitWorktreeId(entityId)) {
    return { kind: 'worktree', worktreeId: entityId }
  }
  return null
}

function absenceHostHints(
  state: AppState,
  entityId: string,
  tabHost: string | undefined
): ExecutionHostId[] {
  const hosts = new Set<ExecutionHostId>()
  const add = (hostId: string | null | undefined) => {
    const parsed = parseExecutionHostId(hostId)
    if (parsed) {
      hosts.add(parsed.id)
    }
  }
  add(tabHost)
  const identity = targetIdentityOf(entityId)
  if (identity?.kind === 'worktree') {
    const repoId = getRepoIdFromWorktreeId(identity.worktreeId)
    for (const repo of state.repos ?? []) {
      if (repo.id === repoId) {
        add(getRepoExecutionHostId(repo))
      }
    }
  }
  add(LOCAL_EXECUTION_HOST_ID)
  return [...hosts]
}

function targetAbsent(
  state: AppState,
  entityId: string,
  identity: TargetIdentity,
  tabHost: string | undefined,
  ownerKey: string
): boolean {
  if (identity.kind === 'folder') {
    if (folderExists(state, identity.folderId)) {
      return false
    }
    const hosts = absenceHostHints(state, entityId, tabHost)
    const location = findBotWorkerTabLocation(entityId, ownerKey)
    if (location) {
      hosts.push(location.targetHostId)
    }
    return [...new Set(hosts)].some((hostId) =>
      workspaceCatalogConfirmsAbsence(state, folderWorkspaceKey(identity.folderId), hostId)
    )
  }
  if (worktreeExists(state, identity.worktreeId)) {
    return false
  }
  const hosts = absenceHostHints(state, entityId, tabHost)
  const location = findBotWorkerTabLocation(entityId, ownerKey)
  if (location) {
    hosts.push(location.targetHostId)
  }
  return [...new Set(hosts)].some((hostId) =>
    worktreeCatalogConfirmsAbsence(state, identity.worktreeId, hostId)
  )
}

function bucketAbsent(state: AppState, workspaceKey: string, tabHost: string | undefined): boolean {
  const scope = parseWorkspaceKey(workspaceKey)
  if (scope?.type === 'folder') {
    if (folderExists(state, scope.folderWorkspaceId)) {
      return false
    }
    const ownerHost = ownerHostIdFor(state, workspaceKey, tabHost)
    return workspaceCatalogConfirmsAbsence(
      state,
      folderWorkspaceKey(scope.folderWorkspaceId),
      ownerHost
    )
  }
  const worktreeId = scope?.type === 'worktree' ? scope.worktreeId : workspaceKey
  if (!splitWorktreeId(worktreeId) || worktreeExists(state, worktreeId)) {
    return false
  }
  const hosts = new Set<ExecutionHostId>()
  const add = (host: string | null | undefined) => {
    const parsed = parseExecutionHostId(host)
    if (parsed) {
      hosts.add(parsed.id)
    }
  }
  add(tabHost)
  for (const repo of state.repos ?? []) {
    if (repo.id === getRepoIdFromWorktreeId(worktreeId)) {
      add(getRepoExecutionHostId(repo))
    }
  }
  add(LOCAL_EXECUTION_HOST_ID)
  return [...hosts].some((hostId) => worktreeCatalogConfirmsAbsence(state, worktreeId, hostId))
}

function purgeAbsentOwnerBuckets(state: AppState): void {
  const snapshot = getWindowOwnershipSnapshot()
  const absent: string[] = []
  const workspaceKeys = new Set([
    ...Object.keys(state.unifiedTabsByWorktree),
    ...Object.keys(state.tabsByWorktree ?? {})
  ])
  for (const workspaceKey of workspaceKeys) {
    if (workspaceKey === FLOATING_TERMINAL_WORKTREE_ID) {
      continue
    }
    const unifiedTabs = state.unifiedTabsByWorktree[workspaceKey] ?? []
    const legacyTabs = state.tabsByWorktree?.[workspaceKey] ?? []
    const tabs: { id: string; executionHostId?: string }[] = unifiedTabs.length
      ? unifiedTabs
      : legacyTabs
    if (tabs.length === 0) {
      continue
    }
    const ownedHere = tabs.every(
      (tab) =>
        !isTabClosePending(tab.id) &&
        isTabOwnedByThisWindow(
          workspaceKey,
          tab.id,
          ownerHostIdFor(state, workspaceKey, tab.executionHostId),
          snapshot
        )
    )
    if (!ownedHere) {
      continue
    }
    if (bucketAbsent(state, workspaceKey, tabs[0]?.executionHostId)) {
      absent.push(workspaceKey)
    }
  }
  if (absent.length > 0) {
    state.purgeWorktreeTerminalState(absent)
  }
}

function closeAbsentReferencingTabs(): void {
  const state = useAppStore.getState()
  const owners = Object.entries(state.unifiedTabsByWorktree)
  for (const [ownerKey, tabs] of owners) {
    for (const tab of tabs ?? []) {
      if (tab.contentType !== 'worktree' || !tab.entityId || tab.entityId === ownerKey) {
        continue
      }
      const identity = targetIdentityOf(tab.entityId)
      if (!identity) {
        continue
      }
      if (!targetAbsent(state, tab.entityId, identity, tab.executionHostId, ownerKey)) {
        continue
      }
      const current = useAppStore.getState()
      const currentTab = current.unifiedTabsByWorktree[ownerKey]?.find(
        (entry) => entry.id === tab.id
      )
      if (!currentTab || currentTab.contentType !== 'worktree' || isTabClosePending(tab.id)) {
        continue
      }
      const snapshot = getWindowOwnershipSnapshot()
      if (
        !isTabOwnedByThisWindow(
          ownerKey,
          tab.id,
          ownerHostIdFor(current, ownerKey, tab.executionHostId),
          snapshot
        )
      ) {
        continue
      }
      // Why: absent targets ignore the reopen ledger so stale blank tabs cannot survive a restart.
      forgetBotWorkerTabLocation(tab.entityId, ownerKey)
      current.closeUnifiedTab(tab.id, {
        preserveWorktreeSelection: true,
        recordInteraction: false
      })
    }
  }
}

/** Closes tabs for worktrees/workspaces deleted or missing from the catalog, independent of worker dispatch state. */
export function reconcileMissingWorktreeTabs(): void {
  const initial = useAppStore.getState()
  if (initial.workspaceSessionReady !== true) {
    return
  }
  purgeAbsentOwnerBuckets(initial)
  closeAbsentReferencingTabs()
}
