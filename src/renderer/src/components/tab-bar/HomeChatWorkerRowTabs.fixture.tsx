import { useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import { NativeChatBackgroundTasksStatus } from '../native-chat/tools/tasks/NativeChatBackgroundTasksStatus'
import type { WorkerDockRowView } from '../native-chat/tools/tasks/dock/WorkerDockRow'
import { useWorkerDockExpandedDetail } from '../native-chat/tools/tasks/dock/worker-dock-open'
import TabBar from './TabBar'

const bot: Bot = {
  id: 'orca',
  name: 'Orca',
  hostId: 'local',
  folder: 'orca',
  folderWorkspaceId: 'fw-orca',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'orca-home-chat',
  createdAt: 0,
  updatedAt: 0
}
const HOME_KEY = folderWorkspaceKey(bot.folderWorkspaceId)
const GROUP_ID = 'bot-home-group'
const WORKSPACE_A = 'repo-1::unavailable-model-picker'
const WORKSPACE_B = 'repo-1::host-grouped-sidebars'
const CHAT_SESSION_ID = bot.chatSessionId!
const noop = (): void => {}
const LOCAL = { kind: 'local' } as const

const HOME_FOLDER: FolderWorkspace = {
  id: bot.folderWorkspaceId,
  projectGroupId: 'group-1',
  name: 'Orca',
  folderPath: '/tmp/orca',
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

function workerWorktree(id: string, displayName: string): Worktree {
  return {
    id,
    repoId: 'repo-1',
    path: `/tmp/${displayName}`,
    head: 'abc123',
    branch: `refs/heads/${displayName}`,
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
    lastActivityAt: 0
  }
}

const WORKTREE_A = workerWorktree(WORKSPACE_A, 'unavailable-model-picker')
const WORKTREE_B = workerWorktree(WORKSPACE_B, 'host-grouped-sidebars')

function homeChatTab(): Tab {
  return {
    id: 'home-tab',
    entityId: CHAT_SESSION_ID,
    groupId: GROUP_ID,
    worktreeId: HOME_KEY,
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

const HOME_TAB = homeChatTab()

function dockRow(index: number, workspaceId: string, title: string): WorkerDockRowView {
  const at = Date.now() - (index + 2) * 60_000
  return {
    kind: 'worker',
    id: `dock:${index}`,
    dispatchId: `ctx_fixture_${index}`,
    source: CHAT_SESSION_ID,
    name: `ORCA-${30 + index}`,
    title,
    agent: 'codex',
    model: 'gpt-6.1-sol',
    state: 'running',
    changedAt: at,
    startedAt: at,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true,
    workspaceId
  }
}

const ROWS = [
  dockRow(0, WORKSPACE_A, 'Handle closed or unavailable Magpie models in the model picker'),
  dockRow(1, WORKSPACE_B, 'Group bot and project sidebars by host with background bands')
]
const ROW_MAP = new Map(ROWS.map((row) => [row.id, row]))
const IDENTITIES = ROWS.map((row) => ({
  ...row,
  hasModel: Boolean(row.model)
}))
const PENDING: ReadonlySet<string> = new Set()

function HomeWorkerRowTabsFixture(): React.JSX.Element {
  const unifiedTabs = useAppStoreEntry('unifiedTabsByWorktree', HOME_KEY) ?? []
  const groups = useAppStoreEntry('groupsByWorktree', HOME_KEY) ?? []
  const activeTabType = useAppStoreEntry('activeTabTypeByWorktree', HOME_KEY) ?? 'agent-session'
  const group = groups.find((candidate) => candidate.id === GROUP_ID)
  const agentSessionTabs = unifiedTabs.filter(
    (tab): tab is Tab & { contentType: 'agent-session' } => tab.contentType === 'agent-session'
  )
  const [expanded, setExpanded] = useState(true)
  const rowDetail = useWorkerDockExpandedDetail({
    expanded,
    target: LOCAL,
    chatSessionId: CHAT_SESSION_ID,
    resolveRow: (id) => {
      const row = ROWS.find((item) => item.id === id)
      return row && { row, reasonCurrent: true }
    }
  })
  const activate = (tabId: string): void => {
    useAppStore.getState().activateTab(tabId, { worktreeId: HOME_KEY })
  }
  return (
    <DndContext>
      <div data-shell-card="" className="w-full">
        <div data-tab-group-strip-id={GROUP_ID} className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[]}
            agentSessionTabs={agentSessionTabs}
            tabBarOrder={group?.tabOrder ?? []}
            activeTabId={group?.activeTabId ?? null}
            activeTabType={activeTabType}
            worktreeId={HOME_KEY}
            groupId={GROUP_ID}
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={activate}
            onActivateAgentSession={activate}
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
        <div className="relative flex h-[320px] flex-col overflow-hidden rounded-b-lg border-x border-b border-border bg-background">
          <div className="min-h-0 flex-1 px-4 py-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">New messages</p>
            <p className="mt-1">Worked for 13 seconds</p>
          </div>
          <div className="relative mx-auto w-full max-w-[calc(var(--chat-content-max-width)+var(--spacing)*6)] shrink-0 px-3 pb-3 sm:px-4">
            <NativeChatBackgroundTasksStatus
              sessionId={CHAT_SESSION_ID}
              tasks={[]}
              settledTasks={[]}
              supportsTaskStop
              offersStopAll={false}
              stoppingTaskIds={PENDING}
              stoppingAll={false}
              indicatorActive
              isVisible
              expanded={expanded}
              onExpandedChange={(value) => {
                if (!value) {
                  rowDetail.clear()
                }
                setExpanded(value)
              }}
              onStop={noop}
              workerRows={ROW_MAP}
              workerIdentities={IDENTITIES}
              onOpenWorker={(row, opener) => rowDetail.openOrToggle(row, opener)}
              expandedWorkerDetail={rowDetail.active}
              onWorkerAction={noop}
              onClearAll={noop}
            />
          </div>
        </div>
      </div>
    </DndContext>
  )
}

const STORE = {
  settings: null,
  ownLineageInstallationId: 'inst-1',
  workspaceSessionReady: true,
  activeWorktreeId: HOME_KEY,
  activeWorkspaceKey: HOME_KEY,
  activeWorkspaceExecutionHostId: 'local' as const,
  activeTabType: 'agent-session' as const,
  activeTabTypeByWorktree: { [HOME_KEY]: 'agent-session' as const },
  activeGroupIdByWorktree: { [HOME_KEY]: GROUP_ID },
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
  worktreesByRepo: { 'repo-1': [WORKTREE_A, WORKTREE_B] },
  unifiedTabsByWorktree: { [HOME_KEY]: [HOME_TAB] },
  groupsByWorktree: {
    [HOME_KEY]: [
      {
        id: GROUP_ID,
        worktreeId: HOME_KEY,
        activeTabId: HOME_TAB.id,
        tabOrder: [HOME_TAB.id],
        recentTabIds: [HOME_TAB.id]
      }
    ]
  },
  layoutByWorktree: { [HOME_KEY]: { type: 'leaf' as const, groupId: GROUP_ID } }
}

function layoutCommand(params: unknown): Record<string, unknown> | null {
  if (typeof params !== 'object' || params === null || !('command' in params)) {
    return null
  }
  const command = params.command
  return typeof command === 'object' && command !== null
    ? (command as Record<string, unknown>)
    : null
}

const setup = (): void => {
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
  stubBots([bot])
  const baseCall = window.api.runtime.call.bind(window.api.runtime)
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (request: { method: string; params?: unknown }) => {
      if (request.method === 'layout.apply') {
        const command = layoutCommand(request.params)
        if (command?.type === 'openWorktreeTab') {
          const tabId = typeof command.tabId === 'string' ? command.tabId : ''
          const targetWorkspaceId =
            typeof command.targetWorkspaceId === 'string' ? command.targetWorkspaceId : ''
          const state = useAppStore.getState()
          const worktree = state.getKnownWorktreeById(targetWorkspaceId)
          const label = worktree?.displayName || targetWorkspaceId
          if (tabId && targetWorkspaceId && !state.getTab(tabId)) {
            state.createUnifiedTab(HOME_KEY, 'worktree', {
              id: tabId,
              entityId: targetWorkspaceId,
              executionHostId: 'local',
              label
            })
          }
          return {
            ok: true,
            result: { ok: true, result: { tabId, groupId: command.groupId } }
          }
        }
        return { ok: true, result: { ok: true, result: {} } }
      }
      if (request.method === 'orchestration.partyLocation') {
        return new Promise(() => {})
      }
      return baseCall(request)
    }
  })
}

const openFirstWorker = async (frame: HTMLElement): Promise<void> => {
  frame.querySelector<HTMLButtonElement>('[data-worker-dock-open="dock:0"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 150))
}

export const homeWorkerTabsBefore = defineFixture({
  width: 760,
  store: STORE,
  setup,
  render: () => <HomeWorkerRowTabsFixture />
})

export const homeWorkerTabAfterRowClick = defineFixture({
  width: 760,
  store: STORE,
  setup,
  interact: openFirstWorker,
  render: () => <HomeWorkerRowTabsFixture />
})
