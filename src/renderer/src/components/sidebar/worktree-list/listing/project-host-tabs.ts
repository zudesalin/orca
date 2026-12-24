import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  getFolderWorkspaceExecutionHostIdForRows,
  getProjectGroupExecutionHostIdForRows
} from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import type { HostSectionOption } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** Hosts the Projects host tabs list: every host its projects reference, in host order. */
export function referencedProjectHostIds(args: {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  repoMap: ReadonlyMap<string, Repo>
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  hostOptions: readonly HostSectionOption[]
  defaultHostId: ExecutionHostId
  selectedHostId?: ExecutionHostId | null
}): ExecutionHostId[] {
  const referenced = new Set<ExecutionHostId>()
  for (const repo of args.repos) {
    referenced.add(getRepoExecutionHostIdOrDefault(repo, args.defaultHostId))
  }
  for (const worktree of args.worktrees) {
    referenced.add(
      getWorktreeExecutionHostId(worktree, args.repoMap.get(worktree.repoId), args.defaultHostId)
    )
  }
  for (const group of args.projectGroups) {
    referenced.add(getProjectGroupExecutionHostIdForRows(group, args.defaultHostId))
  }
  const groupById = new Map(args.projectGroups.map((group) => [group.id, group]))
  for (const folder of args.folderWorkspaces) {
    referenced.add(
      getFolderWorkspaceExecutionHostIdForRows({
        folderWorkspace: folder,
        projectGroup: groupById.get(folder.projectGroupId),
        defaultHostId: args.defaultHostId
      })
    )
  }
  if (args.selectedHostId) {
    referenced.add(args.selectedHostId)
  }
  const optionIds = new Set(args.hostOptions.map((host) => host.id))
  return [
    ...args.hostOptions.map((host) => host.id).filter((id) => referenced.has(id)),
    ...[...referenced].filter((id) => !optionIds.has(id))
  ]
}
