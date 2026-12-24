import { describe, expect, it } from 'vitest'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { HostSectionOption } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { referencedProjectHostIds } from './project-host-tabs'

const SSH = toSshExecutionHostId('box')
const M4 = toRuntimeExecutionHostId('m4')
const GHOST = toRuntimeExecutionHostId('ghost')
const SELECTED = toRuntimeExecutionHostId('elsewhere')

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 1,
  ...extra
})
const worktree = (id: string, repoId: string, extra: Partial<Worktree> = {}): Worktree => ({
  id,
  repoId,
  path: `/w/${id}`,
  branch: `refs/heads/${id}`,
  head: 'h',
  isBare: false,
  isMainWorktree: false,
  displayName: id,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  ...extra
})
const group = (id: string, extra: Partial<ProjectGroup> = {}): ProjectGroup => ({
  id,
  name: id,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1,
  ...extra
})
const folder = (id: string, extra: Partial<FolderWorkspace> = {}): FolderWorkspace => ({
  id,
  projectGroupId: 'default',
  name: id,
  folderPath: `/f/${id}`,
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 0,
  createdAt: 1,
  updatedAt: 1,
  ...extra
})

const HOST_OPTIONS: HostSectionOption[] = [
  { id: 'local', kind: 'local', label: 'Local Mac', detail: 'This computer', health: 'local' },
  { id: SSH, kind: 'ssh', label: 'Build box', detail: 'box.example', health: 'available' },
  { id: M4, kind: 'runtime', label: 'Work Mac', detail: 'm4.example', health: 'available' }
]

describe('referencedProjectHostIds', () => {
  it('lists referenced hosts in host order and appends unregistered or selected hosts', () => {
    const repos = [
      repo('local-app'),
      repo('remote-api', { connectionId: 'box' }),
      repo('ghost-svc', { executionHostId: GHOST })
    ]
    const repoMap = new Map(repos.map((entry) => [entry.id, entry]))
    const ids = referencedProjectHostIds({
      repos,
      worktrees: [
        worktree('local-ws', 'local-app'),
        worktree('remote-ws', 'remote-api', { hostId: SSH }),
        worktree('m4-ws', 'm4-task', { repoId: 'm4-task', hostId: M4 })
      ],
      repoMap,
      projectGroups: [group('remote-group', { connectionId: 'box' })],
      folderWorkspaces: [folder('m4-folder', { executionHostId: M4 })],
      hostOptions: HOST_OPTIONS,
      defaultHostId: 'local',
      selectedHostId: SELECTED
    })
    expect(ids).toEqual(['local', SSH, M4, GHOST, SELECTED])
  })

  it('keeps an empty reference list empty and includes only the selected host when filtering', () => {
    expect(
      referencedProjectHostIds({
        repos: [],
        worktrees: [],
        repoMap: new Map(),
        projectGroups: [],
        folderWorkspaces: [],
        hostOptions: HOST_OPTIONS,
        defaultHostId: 'local'
      })
    ).toEqual([])
    expect(
      referencedProjectHostIds({
        repos: [],
        worktrees: [],
        repoMap: new Map(),
        projectGroups: [],
        folderWorkspaces: [],
        hostOptions: HOST_OPTIONS,
        defaultHostId: 'local',
        selectedHostId: SSH
      })
    ).toEqual([SSH])
  })
})
