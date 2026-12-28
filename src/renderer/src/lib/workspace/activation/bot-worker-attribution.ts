import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  buildWorktreeLineageTree,
  type FolderWorkspaceChildWorktrees
} from '../../../../../shared/folder-workspace-child-worktrees'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import { isBotHome } from '../../../../../shared/bots/workspaces/bot-homes'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { BotWorkerHomeHintEntry } from './bot-worker-home-hints'

function folderOfHint(
  folders: readonly FolderWorkspace[],
  hint: Pick<BotWorkerHomeHintEntry, 'homeKey' | 'homeHostId'>
): FolderWorkspace | undefined {
  return folders.find(
    (folder) =>
      folderWorkspaceKey(folder.id) === hint.homeKey &&
      getRepoExecutionHostId(folder) === hint.homeHostId
  )
}

function isBotOrGroupHome(folder: FolderWorkspace): boolean {
  return (
    readBots().some((bot) => isBotHome(folder, bot)) ||
    readBotGroups().some((group) => isBotHome(folder, group))
  )
}

/** The bot/group Home whose chat started the workspace's active worker, when the host reports one. */
export function hintedBotWorkerHome(
  folders: readonly FolderWorkspace[],
  hints: readonly BotWorkerHomeHintEntry[],
  workspaceKey: string,
  preferredHostId?: ExecutionHostId
): FolderWorkspace | undefined {
  const candidates = hints.filter((hint) => hint.workspaceKey === workspaceKey)
  const ordered = preferredHostId
    ? [
        ...candidates.filter((hint) => hint.homeHostId === preferredHostId),
        ...candidates.filter((hint) => hint.homeHostId !== preferredHostId)
      ]
    : candidates
  for (const hint of ordered) {
    const folder = folderOfHint(folders, hint)
    if (folder && isBotOrGroupHome(folder)) {
      return folder
    }
  }
  return undefined
}

/** Moves active workers' workspaces to the Home their Dispatch's chat started in (over their folder owner). */
export function attributeBotWorkerWorkspaces(
  home: FolderWorkspace,
  tree: FolderWorkspaceChildWorktrees,
  hints: readonly BotWorkerHomeHintEntry[],
  folders: readonly FolderWorkspace[],
  worktrees: readonly Worktree[]
): FolderWorkspaceChildWorktrees {
  if (hints.length === 0) {
    return tree
  }
  const homeKey = folderWorkspaceKey(home.id)
  const homeHost = getRepoExecutionHostId(home)
  const excluded = new Set<string>()
  const hintedHere: string[] = []
  for (const hint of hints) {
    const owner = folderOfHint(folders, hint)
    if (!owner || !isBotOrGroupHome(owner)) {
      continue
    }
    if (folderWorkspaceKey(owner.id) === homeKey && getRepoExecutionHostId(owner) === homeHost) {
      hintedHere.push(hint.workspaceKey)
    } else {
      excluded.add(hint.workspaceKey)
    }
  }
  if (excluded.size === 0 && hintedHere.length === 0) {
    return tree
  }
  const known = new Set<string>()
  for (const root of tree.childWorktrees) {
    known.add(getWorktreeHostIdentity(root))
  }
  for (const children of tree.lineageChildrenByParentIdentity.values()) {
    for (const child of children) {
      known.add(getWorktreeHostIdentity(child))
    }
  }
  const roots = tree.childWorktrees.filter((row) => !excluded.has(row.id))
  for (const workspaceKey of hintedHere) {
    const candidates = worktrees.filter((row) => row.id === workspaceKey && !row.isArchived)
    const row =
      candidates.find((candidate) => (candidate.hostId ?? LOCAL_EXECUTION_HOST_ID) === homeHost) ??
      candidates[0]
    if (row && !known.has(getWorktreeHostIdentity(row))) {
      roots.push(row)
      known.add(getWorktreeHostIdentity(row))
    }
  }
  if (roots.length === tree.childWorktrees.length && excluded.size === 0) {
    return tree
  }
  const childrenOf = (parent: Worktree): readonly Worktree[] =>
    (tree.lineageChildrenByParentIdentity.get(getWorktreeHostIdentity(parent)) ?? []).filter(
      (child) => !excluded.has(child.id)
    )
  return buildWorktreeLineageTree(roots, childrenOf)
}
