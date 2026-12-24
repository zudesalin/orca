import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { reconcileBotWorkerTabs } from '@/lib/workspace/activation/bot-worker-tab-reconcile'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import TabBar from './TabBar'

const bot: Bot = {
  id: 'release-helper',
  name: 'Release helper',
  hostId: 'local',
  folder: 'release-helper',
  folderWorkspaceId: 'fw-release-helper',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'release-helper-chat',
  createdAt: 0,
  updatedAt: 0
}
const WORKSPACE_ID = folderWorkspaceKey(bot.folderWorkspaceId)
const GROUP_ID = 'bot-home-group'
const noop = (): void => {}

const RUNNING_WORKER = 'repo-1::running-worker'
const SETTLED_TASK = 'repo-1::settled-task'
const SETTLED_CHORE = 'repo-1::settled-chore'
const SETTLED_HANDOFF = 'repo-1::settled-handoff'
const DELETED_CHORE = 'repo-1::deleted-chore'

const HOME_FOLDER: FolderWorkspace = {
  id: bot.folderWorkspaceId,
  projectGroupId: 'group-1',
  name: 'Release helper',
  folderPath: '/tmp/release-helper',
  linkedTask: null,
  comment: '',
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  manualOrder: 0,
  lastActivityAt: 0,
  createdAt: 0,
  updatedAt: 0,
  workspaceStatus: 'active'
}

function botWorker(id: string, displayName: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: `/tmp/${id}`,
    head: 'abc123',
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0,
    botOwner: { installationId: 'inst-1', botId: bot.id, how: 'created' }
  }
}

function homeChatTab(): Tab {
  return {
    id: 'home-tab',
    entityId: bot.chatSessionId!,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Home',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0,
    isPinned: true
  }
}

function workerTab(id: string, workspaceKey: string, label: string, sortOrder: number): Tab {
  return {
    id,
    entityId: workspaceKey,
    groupId: GROUP_ID,
    worktreeId: WORKSPACE_ID,
    executionHostId: 'local',
    contentType: 'worktree',
    label,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: sortOrder
  }
}

const HOME_TAB = homeChatTab()
const TABS: Tab[] = [
  HOME_TAB,
  workerTab('running-tab', RUNNING_WORKER, 'Fix flaky upload test', 1),
  workerTab('task-tab', SETTLED_TASK, 'Task 3ff5a0a0', 2),
  workerTab('chore-tab-1', SETTLED_CHORE, 'Chore new child', 3),
  workerTab('chore-tab-2', SETTLED_CHORE, 'Chore new child', 4),
  workerTab('handoff-tab', SETTLED_HANDOFF, 'bot-handoff-main', 5),
  workerTab('deleted-chore-tab', DELETED_CHORE, 'Chore new child worktree', 6)
]

const ACTIVITY: Record<string, 'active' | 'settled'> = {
  [RUNNING_WORKER]: 'active',
  [SETTLED_TASK]: 'settled',
  [SETTLED_CHORE]: 'settled',
  [SETTLED_HANDOFF]: 'settled'
}

function BotWorkerTabsFixture(): React.JSX.Element {
  const unifiedTabs = useAppStoreEntry('unifiedTabsByWorktree', WORKSPACE_ID) ?? []
  const groups = useAppStoreEntry('groupsByWorktree', WORKSPACE_ID) ?? []
  const group = groups.find((candidate) => candidate.id === GROUP_ID)
  const [activeTabId, setActiveTabId] = useState(HOME_TAB.id)
  const agentSessionTabs = unifiedTabs.filter(
    (tab): tab is Tab & { contentType: 'agent-session' } => tab.contentType === 'agent-session'
  )
  return (
    <DndContext>
      <div data-shell-card="">
        <div data-tab-group-strip-id={GROUP_ID} className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[]}
            agentSessionTabs={agentSessionTabs}
            tabBarOrder={group?.tabOrder ?? []}
            activeTabId={activeTabId}
            activeTabType="agent-session"
            worktreeId={WORKSPACE_ID}
            groupId={GROUP_ID}
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={setActiveTabId}
            onActivateAgentSession={setActiveTabId}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={noop}
            onNewBrowserTab={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </div>
      </div>
    </DndContext>
  )
}

const STORE = {
  settings: null,
  ownLineageInstallationId: 'inst-1',
  workspaceSessionReady: true,
  activeWorktreeId: WORKSPACE_ID,
  activeWorkspaceKey: WORKSPACE_ID,
  activeWorkspaceExecutionHostId: 'local' as const,
  activeGroupIdByWorktree: { [WORKSPACE_ID]: GROUP_ID },
  folderWorkspaces: [HOME_FOLDER],
  repos: [
    {
      id: 'repo-1',
      path: '/tmp/repo-1',
      displayName: 'Repo 1',
      badgeColor: '#000',
      addedAt: 0,
      executionHostId: 'local' as const
    }
  ],
  detectedWorktreesByRepo: {
    'repo-1': { repoId: 'repo-1', authoritative: true, source: 'git' as const, worktrees: [] }
  },
  worktreeCatalogAuthorityByRepoHost: {
    [worktreeCatalogVersionKey('repo-1', 'local')]: { executionHostId: 'local' as const }
  },
  worktreesByRepo: {
    'repo-1': [
      botWorker(RUNNING_WORKER, 'Fix flaky upload test'),
      botWorker(SETTLED_TASK, 'Task 3ff5a0a0'),
      botWorker(SETTLED_CHORE, 'Chore new child'),
      botWorker(SETTLED_HANDOFF, 'bot-handoff-main')
    ]
  },
  unifiedTabsByWorktree: { [WORKSPACE_ID]: TABS },
  groupsByWorktree: {
    [WORKSPACE_ID]: [
      {
        id: GROUP_ID,
        worktreeId: WORKSPACE_ID,
        activeTabId: HOME_TAB.id,
        tabOrder: TABS.map((tab) => tab.id),
        recentTabIds: [HOME_TAB.id]
      }
    ]
  },
  layoutByWorktree: { [WORKSPACE_ID]: { type: 'leaf' as const, groupId: GROUP_ID } }
}

const closedTabIds = new Set<string>()
const rpcCalls: string[] = []

function workspacesFromParams(params: unknown): string[] {
  if (typeof params !== 'object' || params === null || !('workspaces' in params)) {
    return []
  }
  return Array.isArray(params.workspaces)
    ? params.workspaces.filter((id): id is string => typeof id === 'string')
    : []
}

function layoutCommandFromParams(params: unknown): { type: string | null; tabIds: string[] } {
  if (typeof params !== 'object' || params === null || !('command' in params)) {
    return { type: null, tabIds: [] }
  }
  const command = params.command
  if (typeof command !== 'object' || command === null) {
    return { type: null, tabIds: [] }
  }
  return {
    type: 'type' in command && typeof command.type === 'string' ? command.type : null,
    tabIds:
      'tabIds' in command && Array.isArray(command.tabIds)
        ? command.tabIds.filter((id): id is string => typeof id === 'string')
        : []
  }
}

const setup = (): void => {
  closedTabIds.clear()
  rpcCalls.length = 0
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  stubBots([bot])
  const baseCall = window.api.runtime.call.bind(window.api.runtime)
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (request: { method: string; params?: unknown }) => {
      rpcCalls.push(request.method)
      if (request.method === 'orchestration.workerWorkspaceActivity') {
        const workspaces = workspacesFromParams(request.params)
        return {
          ok: true,
          result: {
            workspaces: Object.fromEntries(
              workspaces.map((workspace) => [workspace, ACTIVITY[workspace] ?? 'settled'])
            )
          }
        }
      }
      if (request.method === 'layout.apply') {
        const command = layoutCommandFromParams(request.params)
        for (const tabId of command.tabIds) {
          closedTabIds.add(tabId)
        }
        return {
          ok: true,
          result: {
            ok: true,
            result: command.type === 'closeTabs' ? { closed: command.tabIds } : {}
          }
        }
      }
      return baseCall(request)
    }
  })
}

const reconcile = async (): Promise<void> => {
  const { useAppStore } = await import('@/store')
  await reconcileBotWorkerTabs()
  await new Promise((resolve) => setTimeout(resolve, 0))
  const expectedClosed = [
    'task-tab',
    'chore-tab-1',
    'chore-tab-2',
    'handoff-tab',
    'deleted-chore-tab'
  ]
  const closed = [...closedTabIds].sort()
  if (JSON.stringify(closed) !== JSON.stringify(expectedClosed.sort())) {
    throw new Error(
      `Expected settled worker tabs to close, got ${JSON.stringify({ closed, rpcCalls })}`
    )
  }
  if (!rpcCalls.includes('orchestration.workerWorkspaceActivity')) {
    throw new Error('Expected the reconciler to read worker activity')
  }
  // The fixture has no layout stream; apply the tab list main's close frame carries.
  useAppStore.setState((state) => {
    const tabs = (state.unifiedTabsByWorktree[WORKSPACE_ID] ?? []).filter(
      (tab) => !closedTabIds.has(tab.id)
    )
    const groups = (state.groupsByWorktree[WORKSPACE_ID] ?? []).map((group) => ({
      ...group,
      tabOrder: group.tabOrder.filter((id) => !closedTabIds.has(id)),
      recentTabIds: (group.recentTabIds ?? []).filter((id) => !closedTabIds.has(id))
    }))
    return {
      unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [WORKSPACE_ID]: tabs },
      groupsByWorktree: { ...state.groupsByWorktree, [WORKSPACE_ID]: groups }
    }
  })
  await new Promise((resolve) => setTimeout(resolve, 0))
}

export const closedWorkerTabsOpen = defineFixture({
  width: 900,
  store: STORE,
  setup,
  render: () => <BotWorkerTabsFixture />
})

export const closedWorkerTabsReconciled = defineFixture({
  width: 900,
  store: STORE,
  setup,
  interact: reconcile,
  render: () => <BotWorkerTabsFixture />
})
