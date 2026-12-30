import { describe, expect, it } from 'vitest'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../execution-host/execution-host'
import type { ProjectGroup } from '../../project/groups/project-group-types'
import type { Repo } from '../../repository/repo-types'
import type { Worktree } from '../../worktree/types'
import { renderSidebarFeedRows } from '../feed/sidebar-feed-rows'
import type { SidebarFeedPlan } from '../feed/plan-sidebar-feed-rows'
import type { HostSectionOption, HostSectionRow } from './host-section-rows'
import { planSidebarRows } from '../sidebar-row-plan'

const SSH = toSshExecutionHostId('box')
const UNKNOWN = toRuntimeExecutionHostId('ghost')

const repo = (id: string, extra: Partial<Repo> = {}): Repo => ({
  id,
  path: `/r/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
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
  name: `Group ${id}`,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 0,
  updatedAt: 0,
  ...extra
})

const HOST_OPTIONS: HostSectionOption[] = [
  { id: 'local', kind: 'local', label: 'Local Mac', detail: 'This computer', health: 'local' },
  { id: SSH, kind: 'ssh', label: 'Build box', detail: 'box.example', health: 'available' }
]

function renderRows(args: {
  repos: Repo[]
  worktrees: Worktree[]
  projectGroups?: ProjectGroup[]
  collapsedGroups?: ReadonlySet<string>
  hostOptions?: HostSectionOption[]
  visibleWorkspaceHostIds?: readonly ExecutionHostId[] | null
  workspaceHostScope?: 'all' | 'local' | `ssh:${string}` | `runtime:${string}`
  projectWindowScope?: SidebarFeedPlan['projectWindowScope']
}): HostSectionRow[] {
  const repoMap = new Map(args.repos.map((entry) => [entry.id, entry]))
  const worktrees = args.worktrees
  const plan = planSidebarRows({
    groupBy: 'repo',
    sortBy: 'manual',
    worktrees,
    repoMap,
    repos: args.repos,
    prGroupOf: () => 'in-progress',
    workspaceStatuses: [],
    projectOrderBy: 'manual',
    lineageById: {},
    worktreeMap: new Map(worktrees.map((entry) => [entry.id, entry])),
    nestLineage: false,
    projectGroups: args.projectGroups ?? [],
    placeholderRepoIds: new Set(),
    importedWorktreesByRepo: new Map(),
    newExternalWorktreesInboxByRepo: new Map(),
    pendingCreations: [],
    folderWorkspaces: [],
    defaultHostId: 'local',
    pinnedDisplayPolicy: 'single-location',
    filterRepoIds: []
  })
  const { sectionRows } = renderSidebarFeedRows(
    {
      plan,
      workspaceHostOrder: [],
      hostScoped: !args.projectWindowScope,
      orderedHostOptions: args.hostOptions ?? HOST_OPTIONS,
      ...(args.projectWindowScope ? { projectWindowScope: args.projectWindowScope } : {})
    },
    {
      workspaceHostScope: args.workspaceHostScope ?? 'all',
      visibleWorkspaceHostIds: args.visibleWorkspaceHostIds ?? null,
      defaultHostId: 'local',
      localHostLabel: 'Local Mac'
    },
    args.collapsedGroups ?? new Set()
  )
  return sectionRows
}

const signature = (rows: readonly HostSectionRow[]): string[] =>
  rows.map((row) => {
    if (row.type === 'host-header') {
      return `host:${row.hostId}:${row.count}:${row.collapsed ? 'collapsed' : 'open'}`
    }
    if (row.type === 'header') {
      return row.projectGroup
        ? `group:${row.projectGroup.id}`
        : `project:${row.repo?.id ?? row.key}`
    }
    if (row.type === 'item') {
      return `workspace:${row.worktree.id}`
    }
    return row.type
  })

const MULTI_HOST_INPUT = {
  repos: [
    repo('local-app'),
    repo('remote-api', { connectionId: 'box', projectGroupId: 'remote-group' }),
    repo('unknown-svc', { executionHostId: UNKNOWN })
  ],
  worktrees: [
    worktree('local-ws', 'local-app'),
    worktree('remote-ws', 'remote-api', { hostId: SSH }),
    worktree('unknown-ws', 'unknown-svc', { hostId: UNKNOWN })
  ],
  projectGroups: [group('remote-group', { connectionId: 'box' })]
}

describe('Projects host sections', () => {
  it('groups projects, workspaces and project groups under tinted host sections in the default all-hosts view', () => {
    const rows = renderRows(MULTI_HOST_INPUT)
    const hosts = rows.filter((row) => row.type === 'host-header')

    expect(hosts.map((host) => host.hostId)).toEqual(['local', SSH, UNKNOWN])
    expect(hosts.map((host) => host.count)).toEqual([1, 1, 1])
    expect(hosts[0]).toMatchObject({
      label: 'Local Mac',
      detail: 'This computer',
      collapsed: false
    })
    expect(hosts[1]).toMatchObject({ label: 'Build box', detail: 'box.example' })
    expect(hosts[2]).toMatchObject({ label: UNKNOWN, detail: 'Host' })

    const remoteHostIndex = rows.findIndex(
      (row) => row.type === 'host-header' && row.hostId === SSH
    )
    const remoteGroupIndex = rows.findIndex(
      (row) => row.type === 'header' && row.projectGroup?.id === 'remote-group'
    )
    expect(remoteGroupIndex).toBeGreaterThan(remoteHostIndex)
    const nextHostIndex = rows.findIndex(
      (row, index) => index > remoteHostIndex && row.type === 'host-header'
    )
    expect(
      rows.slice(remoteHostIndex + 1, nextHostIndex).every((row) => row.type !== 'host-header')
    ).toBe(true)
    expect(signature(rows)).toContain('host:local:1:open')
    expect(signature(rows)).toContain('host:ssh:box:1:open')
    expect(signature(rows)).toContain('group:remote-group')
    expect(signature(rows)).toContain('workspace:local-ws')
    expect(signature(rows)).toContain('workspace:remote-ws')
    expect(signature(rows)).toContain('workspace:unknown-ws')
  })

  it('collapses one host section by its persisted host key while keeping its count', () => {
    const rows = renderRows({
      ...MULTI_HOST_INPUT,
      collapsedGroups: new Set(['host:ssh:box'])
    })
    const remoteHost = rows.find(
      (row): row is Extract<HostSectionRow, { type: 'host-header' }> =>
        row.type === 'host-header' && row.hostId === SSH
    )!
    expect(remoteHost.collapsed).toBe(true)
    expect(remoteHost.count).toBe(1)
    const remoteHostIndex = rows.indexOf(remoteHost)
    const nextHost = rows.findIndex(
      (row, index) => index > remoteHostIndex && row.type === 'host-header'
    )
    const remoteRows = rows.slice(remoteHostIndex + 1, nextHost === -1 ? undefined : nextHost)
    expect(remoteRows).toHaveLength(0)
    expect(signature(rows)).not.toContain('workspace:remote-ws')
    expect(signature(rows)).toContain('workspace:local-ws')
    expect(rows[0]).toMatchObject({ type: 'host-header', hostId: 'local', collapsed: false })
  })

  it('keeps an existing project group as the inner layer of its host section', () => {
    const rows = renderRows({
      repos: [
        repo('local-a'),
        repo('remote-a', { connectionId: 'box', projectGroupId: 'G' }),
        repo('remote-b', { connectionId: 'box', projectGroupId: 'G' })
      ],
      worktrees: [
        worktree('local-w', 'local-a'),
        worktree('remote-wa', 'remote-a', { hostId: SSH }),
        worktree('remote-wb', 'remote-b', { hostId: SSH })
      ],
      projectGroups: [group('G', { connectionId: 'box' })]
    })
    const hostIndex = rows.findIndex((row) => row.type === 'host-header' && row.hostId === SSH)
    const groupIndex = rows.findIndex(
      (row) => row.type === 'header' && row.projectGroup?.id === 'G'
    )
    expect(hostIndex).toBeGreaterThanOrEqual(0)
    expect(groupIndex).toBeGreaterThan(hostIndex)
    expect(signature(rows).filter((entry) => entry === 'group:G')).toHaveLength(1)
  })

  it('keeps the list flat for a single host or one selected host tab and hides empty sections', () => {
    const singleHost = renderRows({
      repos: [repo('local-a')],
      worktrees: [worktree('local-w', 'local-a')]
    })
    expect(singleHost.some((row) => row.type === 'host-header')).toBe(false)
    expect(signature(singleHost)).toContain('workspace:local-w')

    // Real host filters run before the list plan; this mirrors the rows that survive for one host.
    const selected = renderRows({
      repos: [repo('remote-api', { connectionId: 'box', projectGroupId: 'remote-group' })],
      worktrees: [worktree('remote-ws', 'remote-api', { hostId: SSH })],
      projectGroups: [group('remote-group', { connectionId: 'box' })],
      visibleWorkspaceHostIds: [SSH],
      workspaceHostScope: SSH
    })
    expect(selected.some((row) => row.type === 'host-header')).toBe(false)
    expect(signature(selected)).toContain('workspace:remote-ws')
    expect(signature(selected)).not.toContain('workspace:local-ws')
    expect(signature(selected)).not.toContain('workspace:unknown-ws')
  })

  it('leaves project-window scope flat without host sections', () => {
    const rows = renderRows({
      ...MULTI_HOST_INPUT,
      projectWindowScope: { kind: 'pending' }
    })
    expect(rows.some((row) => row.type === 'host-header')).toBe(false)
  })
})
