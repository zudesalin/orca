import React, { useCallback, useMemo } from 'react'
import { HostGroupTabs, type HostGroupTabItem } from '@/components/sidebar/HostGroupTabs'
import { useTranslate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import { useAppStore } from '@/store'
import type {
  ExecutionHostId,
  ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { WorkspaceHostScope } from '../../../../../../shared/ui-chrome/ui-chrome-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getVisibleSidebarHostIds } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import { hostGroupTone } from '../../../../../../shared/sidebar-list/hosts/host-group-tone'
import type { HostSectionOption } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getHostHeaderDetail } from '../rows/host-header-detail'
import { referencedProjectHostIds } from './project-host-tabs'

/** Host filter tabs above Projects: All plus every host with a project or workspace. */
export function ProjectHostTabs({
  repos,
  worktrees,
  repoMap,
  projectGroups,
  folderWorkspaces,
  hostOptions,
  defaultHostId,
  windowScoped,
  visibleWorkspaceHostIds,
  workspaceHostScope
}: {
  repos: readonly Repo[]
  worktrees: readonly Worktree[]
  repoMap: ReadonlyMap<string, Repo>
  projectGroups: readonly ProjectGroup[]
  folderWorkspaces: readonly FolderWorkspace[]
  hostOptions: readonly HostSectionOption[]
  defaultHostId: ExecutionHostId
  windowScoped: boolean
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  workspaceHostScope: ExecutionHostScope
}): React.JSX.Element | null {
  const t = useTranslate()
  const visibleProjectHostIds = getVisibleSidebarHostIds(
    visibleWorkspaceHostIds,
    workspaceHostScope
  )
  const selectedHostId =
    visibleProjectHostIds && visibleProjectHostIds.length === 1
      ? (visibleProjectHostIds[0] ?? null)
      : null
  const selectProjectHost = useCallback((hostId: string | null) => {
    useAppStore.getState().setWorkspaceHostScope((hostId ?? 'all') as WorkspaceHostScope)
  }, [])
  const items = useMemo<HostGroupTabItem[]>(() => {
    if (windowScoped) {
      return []
    }
    const optionById = new Map(hostOptions.map((host) => [host.id, host]))
    const ordered = referencedProjectHostIds({
      repos,
      worktrees,
      repoMap,
      projectGroups,
      folderWorkspaces,
      hostOptions,
      defaultHostId,
      selectedHostId
    })
    return [
      { id: null, label: t('hostGroups.all', 'All') },
      ...ordered.map((hostId) => {
        const option = optionById.get(hostId)
        const detail = option ? getHostHeaderDetail(option, t) : null
        return {
          id: hostId,
          label: option ? translateHostDisplayLabel(option, t) : hostId,
          detail: detail?.text,
          tone: hostGroupTone(hostId)
        }
      })
    ]
  }, [
    windowScoped,
    repos,
    worktrees,
    repoMap,
    projectGroups,
    folderWorkspaces,
    hostOptions,
    defaultHostId,
    selectedHostId,
    t
  ])
  if (windowScoped || (items.length <= 2 && selectedHostId === null)) {
    return null
  }
  return (
    <div className="shrink-0 px-2 pt-1" data-project-host-tabs="">
      <HostGroupTabs
        items={items}
        selectedId={selectedHostId}
        onSelect={selectProjectHost}
        ariaLabel={t('hostGroups.filterByHost', 'Filter by host')}
      />
    </div>
  )
}
