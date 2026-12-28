import type { AppState } from '@/store/types'
import { explicitBotWorkerHomeTarget } from './bot-worker-explicit-home-target'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import {
  createBotOwnerMatcher,
  isBotHome,
  isHome,
  type BotHomeOwner
} from '../../../../../shared/bots/workspaces/bot-homes'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getWorktreeHostIdentity,
  composeWorktreeHostIdentity
} from '../../../../../shared/worktree/host-qualified-identity'
import { getFolderWorkspaceHostIdentity } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import { lineageStoreKeyOfRow } from '../../../../../shared/worktree/lineage/cross-store-lineage-resolution'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectLineageStoreInstallationId,
  selectSidebarLineageParentIdentities
} from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type {
  FolderWorkspaceActivationOptions,
  WorkspaceActivationOutcome
} from './worktree-activation-outcome'
import type { WorktreeActivationOptions } from './worktree-activation-surface-selection'
import { findBotWorkerHomeHint, listBotWorkerHomeHints } from './bot-worker-home-hints'
import { hintedBotWorkerHome } from './bot-worker-attribution'

export type BotWorkerHomeTarget =
  | {
      kind: 'worktree'
      workspaceKey: string
      worktree: Worktree
      targetHostId: ExecutionHostId | undefined
      homeFolder: FolderWorkspace
      label: string
    }
  | {
      kind: 'folder'
      workspaceKey: string
      folderWorkspace: FolderWorkspace
      targetHostId: ExecutionHostId
      homeFolder: FolderWorkspace
      label: string
    }

export type EmbeddedBotWorkerOptions = Partial<
  Pick<
    WorktreeActivationOptions,
    | 'executionHostId'
    | 'fromOwnerRouting'
    | 'navigationIntent'
    | 'providesInitialSurface'
    | 'notifyHostRuntime'
    | 'runtimeEnvironmentId'
    | 'revealInSidebar'
    | 'agent'
  >
> &
  Partial<
    Pick<FolderWorkspaceActivationOptions, 'setup' | 'backendStartupTerminalSpawned' | 'startup'>
  > &
  Partial<
    Pick<
      WorktreeActivationOptions,
      | 'issueCommand'
      | 'defaultTabs'
      | 'initialCwd'
      | 'worktreeCreationId'
      | 'createNewTerminalForStartup'
    >
  >

export type ActivateHomeFolder = (
  folderWorkspaceId: string,
  opts?: FolderWorkspaceActivationOptions
) => WorkspaceActivationOutcome

function botHomeOfOwner(
  folders: readonly FolderWorkspace[],
  owner: BotHomeOwner
): FolderWorkspace | undefined {
  return folders.find((folder) => isBotHome(folder, owner))
}

/** The bot/group home a bot-owned workspace belongs beside, or null when it is not a worker of this window. */
export function resolveBotWorkerHome(
  state: AppState,
  workspaceKey: string,
  executionHostId?: ExecutionHostId
): BotWorkerHomeTarget | null {
  if (!selectBotsEnabled(state)) {
    return null
  }
  const bots = readBots()
  const groups = readBotGroups()
  const owners: readonly BotHomeOwner[] =
    groups.length === 0 ? bots : bots.length === 0 ? groups : [...bots, ...groups]
  if (owners.length === 0) {
    return null
  }
  const folders = selectFolderWorkspaces(state)
  const statuses = state.runtimeStatusByEnvironmentId
  const matchOwner = bots.length
    ? createBotOwnerMatcher(
        bots.map((bot) => {
          const storeKey = lineageStoreKeyOfRow({ id: '', hostId: bot.hostId })
          return {
            botId: bot.id,
            hostId: bot.hostId,
            folderWorkspaceId: bot.folderWorkspaceId,
            installationId:
              storeKey !== undefined
                ? selectLineageStoreInstallationId(state, statuses, storeKey)
                : undefined
          }
        })
      )
    : null

  const parsed = parseWorkspaceKey(workspaceKey)
  let folderTarget: FolderWorkspace | undefined
  let worktreeTarget: Worktree | undefined
  if (parsed?.type === 'folder') {
    folderTarget = folders.find((folder) => folder.id === parsed.folderWorkspaceId)
    if (!folderTarget || isHome(folderTarget, owners)) {
      return null
    }
  } else {
    worktreeTarget = state.getKnownWorktreeById(workspaceKey, executionHostId)
    if (!worktreeTarget) {
      return null
    }
  }

  const worktreeIndex = new Map<string, Worktree>(
    getIndexedAllWorktrees(selectWorktreesByRepo(state)).map((worktree) => [
      getWorktreeHostIdentity(worktree),
      worktree
    ])
  )
  const folderIndex = new Map<string, FolderWorkspace>(
    folders.map((folder) => [getFolderWorkspaceHostIdentity(folder), folder])
  )
  const parents = selectSidebarLineageParentIdentities(state, statuses)

  const homeOfWorktree = (worktree: Worktree): FolderWorkspace | undefined => {
    if (!worktree.botOwner || !matchOwner) {
      return undefined
    }
    const owner = matchOwner({
      botOwner: worktree.botOwner,
      hostId: worktree.hostId ?? LOCAL_EXECUTION_HOST_ID
    })
    return owner ? botHomeOfOwner(folders, owner) : undefined
  }
  const homeOfFolderStamp = (folder: FolderWorkspace): FolderWorkspace | undefined => {
    if (!folder.botOwner || !matchOwner) {
      return undefined
    }
    const owner = matchOwner({
      botOwner: folder.botOwner,
      hostId: getRepoExecutionHostId(folder)
    })
    const home = owner ? botHomeOfOwner(folders, owner) : undefined
    return home && home !== folder ? home : undefined
  }

  // A Dispatch's starter bot owns its worker while it runs, ahead of the folder the workspace sits in.
  const preferredHintHost = executionHostId ?? worktreeTarget?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const hintedHome = hintedBotWorkerHome(
    folders,
    listBotWorkerHomeHints(),
    workspaceKey,
    preferredHintHost
  )
  if (hintedHome) {
    const hintedTarget = explicitBotWorkerHomeTarget(
      state,
      workspaceKey,
      hintedHome,
      executionHostId
    )
    if (hintedTarget) {
      return hintedTarget
    }
  }

  let home: FolderWorkspace | undefined
  if (folderTarget) {
    home = homeOfFolderStamp(folderTarget)
  }
  const startIdentity = folderTarget
    ? getFolderWorkspaceHostIdentity(folderTarget)
    : getWorktreeHostIdentity(worktreeTarget!)
  const seen = new Set<string>()
  let current: string | undefined = startIdentity
  while (!home && current !== undefined && !seen.has(current)) {
    seen.add(current)
    const folder = folderIndex.get(current)
    if (folder) {
      if (isHome(folder, owners)) {
        home = folder
        break
      }
      home = homeOfFolderStamp(folder)
      if (home) {
        break
      }
    }
    const worktree = worktreeIndex.get(current)
    if (worktree) {
      home = homeOfWorktree(worktree)
      if (home) {
        break
      }
    }
    if (parents) {
      current = parents.get(current)
    } else {
      const edge = worktree ? state.worktreeLineageById[worktree.id] : undefined
      const parentId =
        worktree &&
        edge &&
        (!worktree.instanceId || edge.worktreeInstanceId === worktree.instanceId)
          ? composeWorktreeHostIdentity(
              worktree.hostId ?? LOCAL_EXECUTION_HOST_ID,
              edge.parentWorktreeId
            )
          : undefined
      const parentRow = parentId ? worktreeIndex.get(parentId) : undefined
      current =
        edge &&
        parentRow &&
        (!parentRow.instanceId || edge.parentWorktreeInstanceId === parentRow.instanceId)
          ? parentId
          : undefined
    }
  }
  if (!home) {
    const hinted = findBotWorkerHomeHint(workspaceKey, preferredHintHost)
    const hintFolder = hinted
      ? folders.find(
          (folder) =>
            folderWorkspaceKey(folder.id) === hinted.homeKey &&
            getRepoExecutionHostId(folder) === hinted.homeHostId
        )
      : undefined
    if (hintFolder) {
      return explicitBotWorkerHomeTarget(state, workspaceKey, hintFolder, executionHostId)
    }
    return null
  }

  if (worktreeTarget) {
    return {
      kind: 'worktree',
      workspaceKey,
      worktree: worktreeTarget,
      targetHostId: executionHostId ?? worktreeTarget.hostId,
      homeFolder: home,
      label: worktreeTarget.displayName || worktreeTarget.id
    }
  }
  const targetFolder = folderTarget!
  return {
    kind: 'folder',
    workspaceKey,
    folderWorkspace: targetFolder,
    targetHostId: executionHostId ?? getFolderWorkspaceHostId(targetFolder, state.projectGroups),
    homeFolder: home,
    label: targetFolder.name || targetFolder.folderPath || targetFolder.id
  }
}

export { explicitBotWorkerHomeTarget } from './bot-worker-explicit-home-target'
