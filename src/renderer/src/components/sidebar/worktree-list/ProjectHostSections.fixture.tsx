import { useRef } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { stubBots } from '../../../component-fixtures/fixture-bots'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import {
  toRuntimeExecutionHostId,
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { worktreeWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { WorktreeListGate } from './listing/WorktreeListGate'

const SSH = toSshExecutionHostId('build-box')
const M4 = toRuntimeExecutionHostId('m4')

function makeRepo(id: string, displayName: string, extra: Partial<Repo> = {}): Repo {
  return {
    id,
    path: `/src/${displayName}`,
    displayName,
    badgeColor: '#64748b',
    addedAt: 1,
    ...extra
  }
}

const LOCAL_REPO = makeRepo('orca-local', 'orca', { projectGroupId: 'platform' })
const SSH_REPO = makeRepo('api-remote', 'api', {
  path: '/srv/api',
  connectionId: 'build-box',
  badgeColor: '#0ea5e9'
})
const M4_REPO = makeRepo('design-remote', 'design-kit', {
  path: '/src/design-kit',
  executionHostId: M4,
  badgeColor: '#8b5cf6'
})
const REPOS = [LOCAL_REPO, SSH_REPO, M4_REPO]

const PLATFORM_GROUP: ProjectGroup = {
  id: 'platform',
  name: 'Platform',
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: 0,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}

const NOW = Date.now()
const worktree = (id: string, repo: Repo, displayName: string, hostId: ExecutionHostId) =>
  makeWorktree({
    id,
    repoId: repo.id,
    path: `${repo.path}/${displayName}`,
    branch: `refs/heads/${displayName}`,
    displayName,
    hostId,
    lastActivityAt: NOW - 2 * 60 * 60_000
  })

const WORKTREES = [
  worktree('orca-local::sidebar-polish', LOCAL_REPO, 'sidebar-polish', 'local'),
  worktree('orca-local::host-tabs', LOCAL_REPO, 'host-tabs', 'local'),
  worktree('api-remote::auth-refresh', SSH_REPO, 'auth-refresh', SSH),
  worktree('design-remote::tokens-pass', M4_REPO, 'tokens-pass', M4)
]
const WORKTREES_BY_REPO = Object.fromEntries(
  REPOS.map((entry) => [entry.id, WORKTREES.filter((candidate) => candidate.repoId === entry.id)])
)
const ACTIVE = WORKTREES[0]!

function environment(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id
  }
}

function runtimeStatus(id: string) {
  return { status: createCompatibleRuntimeStatusResponse(id).result, checkedAt: 1 }
}

const FOLDERS: FolderWorkspace[] = []

function scene(options: { width?: number; collapsed?: string[]; selectedHost?: ExecutionHostId }) {
  return defineFixture({
    width: options.width ?? 300,
    store: {
      startupWorktreeRefreshCompleted: true,
      settings: {
        ...getDefaultSettings('/fixture'),
        hostSettingOverrides: { local: { displayLabel: 'Studio Mac' } }
      },
      sshTargetLabels: new Map([['build-box', 'Build box']]),
      sshConnectionStates: new Map([
        [
          'build-box',
          { targetId: 'build-box', status: 'connected' as const, error: null, reconnectAttempt: 0 }
        ]
      ]),
      runtimeEnvironments: [environment('m4', 'Work Mac')],
      runtimeStatusByEnvironmentId: new Map([['m4', runtimeStatus('m4')]]),
      repos: REPOS,
      projectGroups: [PLATFORM_GROUP],
      worktreesByRepo: WORKTREES_BY_REPO,
      folderWorkspaces: FOLDERS,
      activeWorktreeId: ACTIVE.id,
      activeWorkspaceKey: worktreeWorkspaceKey(ACTIVE.id),
      activeWorkspaceExecutionHostId: 'local',
      ...(options.collapsed ? { collapsedGroups: new Set(options.collapsed) } : {}),
      ...(options.selectedHost
        ? {
            workspaceHostScope: options.selectedHost,
            visibleWorkspaceHostIds: [options.selectedHost]
          }
        : {})
    },
    setup: () => stubBots([]),
    render: () => <ProjectsFrame />,
    interact: async (frame) => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (frame.querySelector('[data-worktree-sidebar-content] [data-worktree-virtual-row]')) {
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  })
}

function ProjectsFrame(): React.JSX.Element {
  const offset = useRef(0)
  const anchor = useRef<VirtualizedScrollAnchor>(null)
  return (
    <ConfirmationDialogProvider>
      <div
        className="flex flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground"
        style={{ height: 520 }}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <WorktreeListGate visible scrollOffsetRef={offset} scrollAnchorRef={anchor} />
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

/** Every host's projects as a tinted section under host tabs: Studio Mac, Build box and Work Mac. */
export const allHosts = scene({})
/** Narrow sidebar: host tabs scroll and section labels truncate. */
export const narrow = scene({ width: 240 })
/** Build box folded: its section is one tinted card keeping the workspace count. */
export const collapsedBuildBox = scene({ collapsed: [`host:${SSH}`] })
/** The Work Mac tab selected: its projects show without a section header and its tab is highlighted. */
export const selectedWorkMac = scene({ selectedHost: M4 })
/** Wide sidebar: host names and details have room. */
export const wide = scene({ width: 340 })
