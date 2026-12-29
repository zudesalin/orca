// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { DetectedWorktree, Worktree } from '../../../../../shared/worktree/types'
import type {
  HostQualifiedDetectedWorktreeResult,
  ListDetectedWorktreesArgs
} from '../../../../../shared/worktree/catalog/detected-worktree-provider-contract'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import { createWorktreeEventRuntime } from '@/app-shell/ipc-events/workspace-catalog/worktree-event-runtime'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { openCreatedBotWorkerTabs } from './bot-worker-created-tabs'

type CatalogBot = { id: string; hostId: string; folderWorkspaceId: string }
type BotOwner = NonNullable<Worktree['botOwner']>

const BOT: CatalogBot = { id: 'bot', hostId: 'local', folderWorkspaceId: 'bot-ws' }
const catalog = vi.hoisted((): { bots: CatalogBot[]; groups: CatalogBot[] } => ({
  bots: [],
  groups: []
}))
const mocks = vi.hoisted(() => ({
  activateHome: vi.fn(),
  openThroughOwner: vi.fn()
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => catalog.bots,
  subscribeToBotChanges: () => () => {}
}))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => catalog.groups }))
vi.mock('@/runtime/workspace-layout/intents/layout-owner-content-tab-open', () => ({
  openContentTabThroughLayoutOwner: mocks.openThroughOwner
}))
vi.mock('./folder-workspace-activation', () => ({
  activateAndRevealFolderWorkspaceWithOutcome: mocks.activateHome
}))

const HOME_ID = 'bot-ws'
const HOME_KEY = folderWorkspaceKey(HOME_ID)
const HOME_GROUP = 'home-group'
const REPO_ID = 'repo-1'
const WORKER_ID = 'repo-1::/tmp/worker'
const BOT_OWNER: BotOwner = { installationId: 'inst-1', botId: 'bot', how: 'created' }

function makeTab(overrides: Partial<Tab> & Pick<Tab, 'id' | 'worktreeId' | 'groupId'>): Tab {
  return {
    contentType: 'agent-session',
    entityId: overrides.id,
    label: overrides.id,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1_000,
    ...overrides
  }
}

function makeBotWorker(overrides: Partial<Worktree> = {}): Worktree {
  return makeWorktree({
    id: WORKER_ID,
    repoId: REPO_ID,
    path: '/tmp/worker',
    displayName: 'fix worker',
    hostId: 'local',
    botOwner: BOT_OWNER,
    ...overrides
  })
}

function seedState({
  worktrees,
  tabs,
  activeTabId = 'home-chat',
  extraState = {}
}: {
  worktrees: Worktree[]
  tabs?: Tab[]
  activeTabId?: string
  extraState?: Record<string, unknown>
}) {
  const home = makeFolderWorkspace({
    id: HOME_ID,
    folderPath: '/tmp/home',
    name: 'Bot Home',
    executionHostId: 'local'
  })
  const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
  const allTabs = tabs ?? [homeChat]
  useAppStore.setState({
    settings: null,
    ownLineageInstallationId: 'inst-1',
    folderWorkspaces: [home],
    worktreesByRepo: { [REPO_ID]: worktrees },
    activeWorktreeId: HOME_KEY,
    activeWorkspaceKey: HOME_KEY,
    activeView: 'terminal',
    activeGroupIdByWorktree: { [HOME_KEY]: HOME_GROUP },
    unifiedTabsByWorktree: { [HOME_KEY]: allTabs },
    groupsByWorktree: {
      [HOME_KEY]: [
        {
          id: HOME_GROUP,
          worktreeId: HOME_KEY,
          activeTabId,
          tabOrder: allTabs.map((tab) => tab.id),
          recentTabIds: [activeTabId]
        }
      ]
    },
    layoutByWorktree: { [HOME_KEY]: { type: 'leaf', groupId: HOME_GROUP } },
    ...extraState
  })
}

function openThroughLayoutOwner(): void {
  mocks.openThroughOwner.mockImplementation(
    (_state: unknown, open: { drawHere: () => string; shown: (tabId: string) => void }) => {
      const tabId = open.drawHere()
      open.shown(tabId)
      return true
    }
  )
}

function worktreeTabs() {
  return (useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []).filter(
    (tab) => tab.contentType === 'worktree'
  )
}

beforeEach(() => {
  catalog.bots = []
  catalog.groups = []
  mocks.activateHome.mockReset().mockReturnValue({ opened: { primaryTabId: null } })
  mocks.openThroughOwner.mockReset()
})

afterEach(() => {
  catalog.bots = []
  catalog.groups = []
  mocks.openThroughOwner.mockReset()
  mocks.activateHome.mockReset()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('openCreatedBotWorkerTabs', () => {
  it('adds a Home worktree tab for a newly created bot worker without changing the active chat', () => {
    catalog.bots = [BOT]
    seedState({ worktrees: [makeBotWorker()] })
    openThroughLayoutOwner()

    openCreatedBotWorkerTabs({ state: useAppStore.getState(), repoId: REPO_ID, before: new Set() })

    expect(mocks.activateHome).not.toHaveBeenCalled()
    expect(mocks.openThroughOwner).toHaveBeenCalledTimes(1)
    const [, open] = mocks.openThroughOwner.mock.calls[0]!
    expect(open.worktreeId).toBe(HOME_KEY)
    expect(open.command).toMatchObject({
      type: 'openWorktreeTab',
      targetWorkspaceId: WORKER_ID,
      groupId: HOME_GROUP
    })

    const state = useAppStore.getState()
    const tabs = worktreeTabs()
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({
      contentType: 'worktree',
      entityId: WORKER_ID,
      label: 'fix worker',
      groupId: HOME_GROUP,
      executionHostId: 'local'
    })
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
    expect(state.activeWorktreeId).toBe(HOME_KEY)
    expect(state.unifiedTabsByWorktree[HOME_KEY]?.some((tab) => tab.id === 'home-chat')).toBe(true)
  })

  it('reuses the existing worktree tab when the worker already has one without selecting it', () => {
    catalog.bots = [BOT]
    const existing = makeTab({
      id: 'worker-tab',
      worktreeId: HOME_KEY,
      groupId: HOME_GROUP,
      contentType: 'worktree',
      entityId: WORKER_ID,
      label: 'fix worker',
      executionHostId: 'local'
    })
    seedState({
      worktrees: [makeBotWorker()],
      tabs: [makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP }), existing]
    })

    openCreatedBotWorkerTabs({ state: useAppStore.getState(), repoId: REPO_ID, before: new Set() })

    expect(mocks.openThroughOwner).not.toHaveBeenCalled()
    expect(worktreeTabs()).toHaveLength(1)
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
    expect(mocks.activateHome).not.toHaveBeenCalled()
  })

  it('adds no duplicate tab when the same already-open worker is reported again', () => {
    catalog.bots = [BOT]
    seedState({ worktrees: [makeBotWorker()] })
    openThroughLayoutOwner()

    openCreatedBotWorkerTabs({ state: useAppStore.getState(), repoId: REPO_ID, before: new Set() })
    openCreatedBotWorkerTabs({ state: useAppStore.getState(), repoId: REPO_ID, before: new Set() })

    expect(mocks.openThroughOwner).toHaveBeenCalledTimes(1)
    expect(worktreeTabs()).toHaveLength(1)
  })

  it('ignores worktrees already present before the refresh', () => {
    catalog.bots = [BOT]
    const worker = makeBotWorker()
    seedState({ worktrees: [worker] })

    openCreatedBotWorkerTabs({
      state: useAppStore.getState(),
      repoId: REPO_ID,
      before: new Set([getWorktreeHostIdentity(worker)])
    })

    expect(mocks.activateHome).not.toHaveBeenCalled()
    expect(mocks.openThroughOwner).not.toHaveBeenCalled()
    expect(worktreeTabs()).toHaveLength(0)
  })

  it.each([
    { label: 'an ordinary non-bot worktree', botOwner: undefined },
    {
      label: 'a handed-over bot worktree',
      botOwner: { installationId: 'inst-1', botId: 'bot', how: 'handed-over' as const }
    }
  ])('ignores $label', ({ botOwner }) => {
    catalog.bots = [BOT]
    seedState({ worktrees: [makeBotWorker({ botOwner })] })

    openCreatedBotWorkerTabs({ state: useAppStore.getState(), repoId: REPO_ID, before: new Set() })

    expect(mocks.activateHome).not.toHaveBeenCalled()
    expect(mocks.openThroughOwner).not.toHaveBeenCalled()
    expect(worktreeTabs()).toHaveLength(0)
  })

  it('ignores a renamed worktree reported as a new id', () => {
    catalog.bots = [BOT]
    seedState({ worktrees: [makeBotWorker()] })

    openCreatedBotWorkerTabs({
      state: useAppStore.getState(),
      repoId: REPO_ID,
      before: new Set(),
      renamed: { oldWorktreeId: 'repo-1::/tmp/old', newWorktreeId: WORKER_ID }
    })

    expect(mocks.activateHome).not.toHaveBeenCalled()
    expect(mocks.openThroughOwner).not.toHaveBeenCalled()
    expect(worktreeTabs()).toHaveLength(0)
  })

  it('leaves the new worktree to the window owning the bot Home without routing focus', () => {
    catalog.bots = [BOT]
    seedState({ worktrees: [makeBotWorker()] })
    const openBot = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('api', { ...window.api, ownership: { openBot } })
    try {
      setWindowOwnershipSnapshot({
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'workspace-window-1' }
      })

      openCreatedBotWorkerTabs({
        state: useAppStore.getState(),
        repoId: REPO_ID,
        before: new Set()
      })

      expect(openBot).not.toHaveBeenCalled()
      expect(mocks.activateHome).not.toHaveBeenCalled()
      expect(mocks.openThroughOwner).not.toHaveBeenCalled()
      expect(worktreeTabs()).toHaveLength(0)
      expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens a paired-host worker through its execution host id', () => {
    catalog.bots = [BOT]
    const worker = makeBotWorker({ hostId: 'runtime:env-1', path: '/remote/worker' })
    seedState({ worktrees: [worker] })
    openThroughLayoutOwner()

    openCreatedBotWorkerTabs({
      state: useAppStore.getState(),
      repoId: REPO_ID,
      before: new Set(),
      executionHostId: 'runtime:env-1'
    })

    expect(mocks.openThroughOwner).toHaveBeenCalledTimes(1)
    expect(worktreeTabs()).toHaveLength(1)
    expect(worktreeTabs()[0]).toMatchObject({ entityId: WORKER_ID, label: 'fix worker' })
  })
})

describe('worktree refresh auto-opens created bot workers', () => {
  const REFRESH_REPO = 'repo-refresh-bot'
  const MAIN_ID = `${REFRESH_REPO}::/repos/${REFRESH_REPO}/main`
  const NEW_ID = `${REFRESH_REPO}::/repos/${REFRESH_REPO}/worker`

  function makeDetected(name: string, overrides: Partial<DetectedWorktree> = {}): DetectedWorktree {
    const path = `/repos/${REFRESH_REPO}/${name}`
    return {
      id: `${REFRESH_REPO}::${path}`,
      repoId: REFRESH_REPO,
      path,
      head: `head-${name}`,
      branch: `refs/heads/${name}`,
      isBare: false,
      isMainWorktree: false,
      displayName: name,
      displayNameMode: 'automatic',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1000,
      ownership: 'orca-managed',
      selectedCheckout: false,
      visible: true,
      hostId: 'local',
      ...overrides
    }
  }

  function seedRefreshState() {
    catalog.bots = [BOT]
    const mainVisible = makeWorktree({
      id: MAIN_ID,
      repoId: REFRESH_REPO,
      path: `/repos/${REFRESH_REPO}/main`,
      displayName: 'main',
      hostId: 'local',
      isMainWorktree: true
    })
    const fetchWorktreeLineage = vi.fn(async () => undefined)
    seedState({
      worktrees: [mainVisible],
      extraState: {
        repos: [
          {
            id: REFRESH_REPO,
            path: `/repos/${REFRESH_REPO}/main`,
            displayName: REFRESH_REPO,
            badgeColor: '#000',
            addedAt: 0
          }
        ],
        worktreesByRepo: { [REFRESH_REPO]: [mainVisible] },
        detectedWorktreesByRepo: {},
        fetchWorktreeLineage,
        purgeWorktreeTerminalState: vi.fn(),
        removeWorkspaceSpaceWorktrees: vi.fn()
      }
    })
    return { fetchWorktreeLineage }
  }

  function mountRefreshRuntime(rows: DetectedWorktree[]) {
    const pending: { resolve: (result: HostQualifiedDetectedWorktreeResult) => void }[] = []
    const listDetected = vi.fn(
      (args: ListDetectedWorktreesArgs) =>
        new Promise<HostQualifiedDetectedWorktreeResult>((resolve) => {
          pending.push({ resolve })
          queueMicrotask(() => {
            resolve({
              providerRequestId: args.providerRequestId,
              repoId: args.repoId,
              authority: { kind: 'local', executionHostId: 'local' },
              status: 'complete',
              result: {
                repoId: args.repoId,
                authoritative: true,
                source: 'git',
                catalogVersion: { epoch: 'e1', sequence: 2 },
                worktrees: rows
              }
            })
          })
        })
    )
    const prevApi = window.api
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test exercises local worktree listing and watcher refresh paths only.
    window.api = {
      worktrees: {
        listDetected,
        cancelListDetected: vi.fn(async () => undefined),
        listLineage: vi.fn(async () => ({ revision: 1, entries: [] }))
      }
    } as unknown as Window['api']
    const unsubs: (() => void)[] = []
    const runtime = createWorktreeEventRuntime(unsubs, () => false)
    return {
      listDetected,
      runtime,
      cleanup: () => {
        window.api = prevApi
        for (const unsub of unsubs) {
          unsub()
        }
      }
    }
  }

  it('auto-adds a bot worker tab after worktreesChanged without selecting it or duplicating tabs', async () => {
    const { fetchWorktreeLineage } = seedRefreshState()
    const mainRow = makeDetected('main', { isMainWorktree: true, selectedCheckout: true })
    const workerRow = makeDetected('worker', {
      id: NEW_ID,
      displayName: 'fix worker',
      botOwner: BOT_OWNER
    })
    const { runtime, listDetected, cleanup } = mountRefreshRuntime([mainRow, workerRow])
    openThroughLayoutOwner()
    try {
      runtime.worktreeChangeRefreshQueue.enqueue({
        repoId: REFRESH_REPO,
        forceLocalOwner: true
      })

      await vi.waitFor(() => expect(mocks.openThroughOwner).toHaveBeenCalledTimes(1))
      expect(listDetected).toHaveBeenCalledTimes(1)
      expect(fetchWorktreeLineage).toHaveBeenCalledTimes(1)

      const tabs = worktreeTabs()
      expect(tabs).toHaveLength(1)
      expect(tabs[0]).toMatchObject({ entityId: NEW_ID, label: 'fix worker' })
      expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
      expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
      expect(
        useAppStore.getState().unifiedTabsByWorktree[HOME_KEY]?.some((t) => t.id === 'home-chat')
      ).toBe(true)

      runtime.worktreeChangeRefreshQueue.enqueue({
        repoId: REFRESH_REPO,
        forceLocalOwner: true
      })
      await vi.waitFor(() => expect(listDetected).toHaveBeenCalledTimes(2))
      await vi.waitFor(() => expect(fetchWorktreeLineage).toHaveBeenCalledTimes(2))

      expect(mocks.openThroughOwner).toHaveBeenCalledTimes(1)
      expect(worktreeTabs()).toHaveLength(1)
      expect(selectWorktreesByRepo(useAppStore.getState())[REFRESH_REPO]?.map((w) => w.id)).toEqual(
        [MAIN_ID, NEW_ID]
      )
    } finally {
      cleanup()
    }
  })

  it('does not auto-open ordinary work created by a user', async () => {
    const { fetchWorktreeLineage } = seedRefreshState()
    const mainRow = makeDetected('main', { isMainWorktree: true, selectedCheckout: true })
    const ordinaryRow = makeDetected('feature', { id: NEW_ID, displayName: 'feature' })
    const { runtime, listDetected, cleanup } = mountRefreshRuntime([mainRow, ordinaryRow])
    try {
      runtime.worktreeChangeRefreshQueue.enqueue({
        repoId: REFRESH_REPO,
        forceLocalOwner: true
      })
      await vi.waitFor(() => expect(listDetected).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(fetchWorktreeLineage).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mocks.activateHome).not.toHaveBeenCalled()
      expect(mocks.openThroughOwner).not.toHaveBeenCalled()
      expect(worktreeTabs()).toHaveLength(0)
    } finally {
      cleanup()
    }
  })

  it('does not auto-open a new bot worker when another window owns the bot Home', async () => {
    const { fetchWorktreeLineage } = seedRefreshState()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'workspace-window-1' }
    })
    const mainRow = makeDetected('main', { isMainWorktree: true, selectedCheckout: true })
    const workerRow = makeDetected('worker', {
      id: NEW_ID,
      displayName: 'fix worker',
      botOwner: BOT_OWNER
    })
    const { runtime, listDetected, cleanup } = mountRefreshRuntime([mainRow, workerRow])
    try {
      runtime.worktreeChangeRefreshQueue.enqueue({
        repoId: REFRESH_REPO,
        forceLocalOwner: true
      })
      await vi.waitFor(() => expect(listDetected).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(fetchWorktreeLineage).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(mocks.activateHome).not.toHaveBeenCalled()
      expect(mocks.openThroughOwner).not.toHaveBeenCalled()
      expect(worktreeTabs()).toHaveLength(0)
    } finally {
      cleanup()
    }
  })
})
