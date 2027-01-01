// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import { openWorkerDockRow } from '@/components/native-chat/tools/tasks/dock/worker-dock-open'
import type { WorkerDockRowView } from '@/components/native-chat/tools/tasks/dock/WorkerDockRow'
import {
  botHomeFolderOfChat,
  openBotWorkerInHomeTab,
  resolveBotWorkerHome
} from './bot-worker-home-tab'
import { ensureBotWorkerTabInBotHome, ensureBotWorkerTabInChatHome } from './bot-worker-chat-tab'
import {
  _resetBotWorkerTabLedgerForTests,
  findBotWorkerTabLocation,
  markBotWorkerTabDismissed
} from './bot-worker-tab-ledger'
import { _resetBotWorkerHomeHintsForTests, setBotWorkerHomeHints } from './bot-worker-home-hints'

type CatalogBot = { id: string; hostId: 'local'; folderWorkspaceId: string }
type CatalogGroup = CatalogBot

const BOT: CatalogBot = { id: 'bot', hostId: 'local', folderWorkspaceId: 'bot-ws' }
const catalog = vi.hoisted((): { bots: CatalogBot[]; groups: CatalogGroup[] } => ({
  bots: [],
  groups: []
}))
const openThroughOwner = vi.hoisted(() => vi.fn())
const crewOpen = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => {}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => catalog.bots }))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => catalog.groups }))
vi.mock('@/runtime/workspace-layout/intents/layout-owner-content-tab-open', () => ({
  openContentTabThroughLayoutOwner: openThroughOwner
}))
vi.mock('@/lib/agent-session/open/open-agent-message-sender', () => ({
  openOrchestrationCrewAgent: crewOpen
}))

const HOME_ID = 'bot-ws'
const HOME_KEY = folderWorkspaceKey(HOME_ID)
const WORKER_ID = 'repo-1::/tmp/worker'
const HOME_GROUP = 'home-group'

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

function seedWorkerHome({
  botOwner = { installationId: 'inst-1', botId: 'bot', how: 'created' as const },
  botEnabled = true,
  tabs,
  activeTabId = 'home-chat',
  extraFolders = []
}: {
  botOwner?: {
    installationId: string
    botId: string
    how: 'created' | 'handed-over'
    released?: true
  } | null
  botEnabled?: boolean
  tabs?: Tab[]
  activeTabId?: string
  extraFolders?: ReturnType<typeof makeFolderWorkspace>[]
} = {}) {
  const home = makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' })
  const worker = makeWorktree({
    id: WORKER_ID,
    repoId: 'repo-1',
    path: '/tmp/worker',
    displayName: 'fix worker',
    ...(botOwner ? { botOwner } : {})
  })
  const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
  const allTabs = tabs ?? [homeChat]
  useAppStore.setState({
    settings: botEnabled ? null : createGlobalSettingsFixture({ botsEnabled: false }),
    ownLineageInstallationId: 'inst-1',
    folderWorkspaces: [home, ...extraFolders],
    worktreesByRepo: { 'repo-1': [worker] },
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
    layoutByWorktree: { [HOME_KEY]: { type: 'leaf', groupId: HOME_GROUP } }
  })
}

function drawThroughOwner(): void {
  openThroughOwner.mockImplementation(
    (
      _state: unknown,
      open: { drawHere: (tabId?: string) => string; shown: (tabId: string) => void }
    ) => {
      const tabId = open.drawHere()
      open.shown(tabId)
      return true
    }
  )
}

function homeTabs(): Tab[] {
  return useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []
}

function worktreeTabs(): Tab[] {
  return homeTabs().filter((tab) => tab.contentType === 'worktree')
}

function dockRow(overrides: Partial<WorkerDockRowView> = {}): WorkerDockRowView {
  return {
    kind: 'worker',
    id: 'worker-row',
    dispatchId: 'ctx_worker',
    source: 'home-chat',
    name: 'fix worker',
    title: 'fix worker',
    model: null,
    state: 'running',
    changedAt: 1,
    startedAt: 1,
    reason: null,
    settlement: null,
    resultId: null,
    workspaceId: WORKER_ID,
    stoppable: true,
    ownerActionsAvailable: true,
    ...overrides
  }
}

function activateHomeSpy() {
  return vi.fn(() => ({ opened: { primaryTabId: null } }))
}

afterEach(() => {
  catalog.bots = []
  catalog.groups = []
  openThroughOwner.mockReset()
  crewOpen.mockReset()
  crewOpen.mockResolvedValue(undefined)
  _resetBotWorkerTabLedgerForTests()
  _resetBotWorkerHomeHintsForTests()
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

describe('resolveBotWorkerHome', () => {
  it('finds the bot Home of a bot-owned worktree and of a bot-stamped folder worker', () => {
    catalog.bots = [BOT]
    seedWorkerHome()
    expect(resolveBotWorkerHome(useAppStore.getState(), WORKER_ID)).toMatchObject({
      kind: 'worktree',
      workspaceKey: WORKER_ID,
      label: 'fix worker',
      homeFolder: { id: HOME_ID }
    })

    const home = makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home' })
    const folderWorker = makeFolderWorkspace({
      id: 'worker-folder',
      folderPath: '/tmp/worker-folder',
      name: 'worker folder',
      botOwner: { installationId: 'inst-1', botId: 'bot', how: 'created' }
    })
    useAppStore.setState({ folderWorkspaces: [home, folderWorker] })
    const folderKey = folderWorkspaceKey('worker-folder')
    expect(resolveBotWorkerHome(useAppStore.getState(), folderKey)).toMatchObject({
      kind: 'folder',
      workspaceKey: folderKey,
      label: 'worker folder',
      homeFolder: { id: HOME_ID }
    })
  })

  it('returns null for Home itself, non-bot workspaces, mismatched owners, and disabled bots', () => {
    catalog.bots = [BOT]
    seedWorkerHome()
    expect(resolveBotWorkerHome(useAppStore.getState(), HOME_KEY)).toBeNull()

    const orphan = makeWorktree({ id: 'repo-1::/tmp/orphan', repoId: 'repo-1' })
    useAppStore.setState((state) => ({
      worktreesByRepo: { 'repo-1': [...state.worktreesByRepo['repo-1']!, orphan] }
    }))
    expect(resolveBotWorkerHome(useAppStore.getState(), 'repo-1::/tmp/orphan')).toBeNull()

    seedWorkerHome({ botOwner: { installationId: 'inst-1', botId: 'other-bot', how: 'created' } })
    expect(resolveBotWorkerHome(useAppStore.getState(), WORKER_ID)).toBeNull()

    seedWorkerHome({ botEnabled: false })
    expect(resolveBotWorkerHome(useAppStore.getState(), WORKER_ID)).toBeNull()
  })

  it("prefers the Dispatch starter's Home hint over the worktree's bot owner", () => {
    const starterBot: CatalogBot = { id: 'orca', hostId: 'local', folderWorkspaceId: 'orca-ws' }
    catalog.bots = [BOT, starterBot]
    seedWorkerHome({
      extraFolders: [
        makeFolderWorkspace({ id: 'orca-ws', folderPath: '/tmp/orca-home', name: 'Orca Home' })
      ]
    })
    expect(resolveBotWorkerHome(useAppStore.getState(), WORKER_ID)?.homeFolder.id).toBe(HOME_ID)

    setBotWorkerHomeHints('local', { [WORKER_ID]: folderWorkspaceKey('orca-ws') })
    expect(resolveBotWorkerHome(useAppStore.getState(), WORKER_ID)).toMatchObject({
      workspaceKey: WORKER_ID,
      homeFolder: { id: 'orca-ws' }
    })
  })
})

describe('openBotWorkerInHomeTab', () => {
  it('opens a worktree tab beside Home chat through the layout owner and selects it', () => {
    catalog.bots = [BOT]
    seedWorkerHome()
    openThroughOwner.mockImplementation(
      (_state: unknown, open: { drawHere: () => string; shown: (tabId: string) => void }) => {
        const tabId = open.drawHere()
        open.shown(tabId)
        return true
      }
    )
    const activateHome = activateHomeSpy()

    const outcome = openBotWorkerInHomeTab(
      WORKER_ID,
      { providesInitialSurface: true },
      activateHome
    )

    expect(outcome).toMatchObject({ opened: { primaryTabId: null } })
    expect(activateHome).toHaveBeenCalledWith(
      HOME_ID,
      expect.objectContaining({ executionHostId: 'local', providesInitialSurface: true })
    )
    expect(openThroughOwner).toHaveBeenCalledTimes(1)
    const [, open] = openThroughOwner.mock.calls[0]!
    expect(open.worktreeId).toBe(HOME_KEY)
    expect(open.command).toMatchObject({
      type: 'openWorktreeTab',
      targetWorkspaceId: WORKER_ID,
      groupId: HOME_GROUP
    })
    expect(open.facts).toEqual({ label: 'fix worker' })

    const state = useAppStore.getState()
    const worktreeTabs = (state.unifiedTabsByWorktree[HOME_KEY] ?? []).filter(
      (tab) => tab.contentType === 'worktree'
    )
    expect(worktreeTabs).toHaveLength(1)
    expect(worktreeTabs[0]).toMatchObject({
      entityId: WORKER_ID,
      label: 'fix worker',
      groupId: HOME_GROUP,
      executionHostId: 'local'
    })
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(worktreeTabs[0]!.id)
    expect(state.unifiedTabsByWorktree[HOME_KEY]?.some((tab) => tab.id === 'home-chat')).toBe(true)
  })

  it('reuses the existing tab when the same worker is entered again', () => {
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
    seedWorkerHome({
      tabs: [makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP }), existing]
    })
    const activateHome = activateHomeSpy()

    openBotWorkerInHomeTab(WORKER_ID, { providesInitialSurface: true }, activateHome)
    openBotWorkerInHomeTab(WORKER_ID, { providesInitialSurface: true }, activateHome)

    expect(openThroughOwner).not.toHaveBeenCalled()
    const state = useAppStore.getState()
    expect(
      (state.unifiedTabsByWorktree[HOME_KEY] ?? []).filter((tab) => tab.contentType === 'worktree')
    ).toHaveLength(1)
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('worker-tab')
  })

  it('draws locally when the layout owner does not take the open', () => {
    catalog.bots = [BOT]
    seedWorkerHome()
    openThroughOwner.mockReturnValue(false)

    const outcome = openBotWorkerInHomeTab(
      WORKER_ID,
      { providesInitialSurface: true },
      activateHomeSpy()
    )

    expect(outcome).not.toBeNull()
    const state = useAppStore.getState()
    const worktreeTabs = (state.unifiedTabsByWorktree[HOME_KEY] ?? []).filter(
      (tab) => tab.contentType === 'worktree'
    )
    expect(worktreeTabs).toHaveLength(1)
    expect(worktreeTabs[0]).toMatchObject({ entityId: WORKER_ID, label: 'fix worker' })
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(worktreeTabs[0]!.id)
  })

  it('leaves worker opens owned by another window to the normal owner routing', () => {
    catalog.bots = [BOT]
    seedWorkerHome()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('local', WORKER_ID)]: 'workspace-window-1' }
    })
    const activateHome = activateHomeSpy()

    expect(
      openBotWorkerInHomeTab(WORKER_ID, { providesInitialSurface: true }, activateHome)
    ).toBeNull()
    expect(activateHome).not.toHaveBeenCalled()

    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('local', WORKER_ID)]: 'workspace-window-1' }
    })
    openThroughOwner.mockReturnValue(false)
    expect(
      openBotWorkerInHomeTab(
        WORKER_ID,
        { providesInitialSurface: true, fromOwnerRouting: true },
        activateHome
      )
    ).not.toBeNull()
    expect(activateHome).toHaveBeenCalledTimes(1)
  })
})

describe('ensureBotWorkerTabInChatHome', () => {
  it('opens an existing-worktree worker in the chat Home and activates it, reusing the tab on repeat clicks', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()
    markBotWorkerTabDismissed(WORKER_ID, HOME_KEY, 'local')

    expect(ensureBotWorkerTabInChatHome('home-chat', WORKER_ID)).toBe(true)

    const tabs = worktreeTabs()
    expect(tabs).toHaveLength(1)
    expect(tabs[0]).toMatchObject({
      entityId: WORKER_ID,
      label: 'fix worker',
      groupId: HOME_GROUP,
      executionHostId: 'local'
    })
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(tabs[0]!.id)
    expect(homeTabs().some((tab) => tab.id === 'home-chat')).toBe(true)
    expect(findBotWorkerTabLocation(WORKER_ID, HOME_KEY)).toMatchObject({
      workspaceKey: WORKER_ID,
      homeKey: HOME_KEY,
      homeHostId: 'local',
      targetHostId: 'local'
    })
    expect(openThroughOwner).toHaveBeenCalledTimes(1)

    expect(ensureBotWorkerTabInChatHome('home-chat', WORKER_ID)).toBe(true)
    expect(worktreeTabs()).toHaveLength(1)
    expect(openThroughOwner).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(tabs[0]!.id)
  })

  it('opens the chat Home tab for an ended worker whose worktree still exists', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()

    openWorkerDockRow(dockRow({ state: 'saving' }), { kind: 'local' }, true, undefined, 'home-chat')

    expect(worktreeTabs()).toHaveLength(1)
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(
      worktreeTabs()[0]!.id
    )
  })

  it('creates no tab when the worker workspace was deleted and still reports the dispatch', async () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()
    useAppStore.setState({ worktreesByRepo: { 'repo-1': [] } })
    const ended = vi.fn()

    openWorkerDockRow(dockRow({ state: 'saving' }), { kind: 'local' }, true, ended, 'home-chat')
    await Promise.resolve()

    expect(homeTabs().map((tab) => tab.id)).toEqual(['home-chat'])
    expect(crewOpen).toHaveBeenCalledTimes(1)
    expect(crewOpen.mock.calls[0]?.[0]).toMatchObject({
      partyKey: 'worker-row',
      openTarget: { kind: 'dispatch', address: 'dispatch:ctx_worker' }
    })
  })

  it('creates no tab for an unknown chat session or a disabled bot', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()

    expect(botHomeFolderOfChat('missing-chat')).toBeNull()
    expect(ensureBotWorkerTabInChatHome('missing-chat', WORKER_ID)).toBe(false)
    expect(worktreeTabs()).toHaveLength(0)

    seedWorkerHome({ botOwner: null, botEnabled: false })
    expect(ensureBotWorkerTabInChatHome('home-chat', WORKER_ID)).toBe(false)
    expect(worktreeTabs()).toHaveLength(0)
  })

  it('opens a worker tab through a known bot Home without a chat session', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()

    expect(ensureBotWorkerTabInBotHome(BOT, WORKER_ID)).toBe(true)
    expect(worktreeTabs()).toHaveLength(1)
  })

  it("opens the worker tab in the Dispatch starter's Home even when another bot owns its folder", () => {
    const starterBot: CatalogBot = { id: 'orca', hostId: 'local', folderWorkspaceId: 'orca-ws' }
    catalog.bots = [BOT, starterBot]
    seedWorkerHome({
      extraFolders: [
        makeFolderWorkspace({ id: 'orca-ws', folderPath: '/tmp/orca-home', name: 'Orca Home' })
      ]
    })
    drawThroughOwner()
    setBotWorkerHomeHints('local', { [WORKER_ID]: folderWorkspaceKey('orca-ws') })

    expect(ensureBotWorkerTabInBotHome(BOT, WORKER_ID)).toBe(true)
    const orcaKey = folderWorkspaceKey('orca-ws')
    const starterTabs = (useAppStore.getState().unifiedTabsByWorktree[orcaKey] ?? []).filter(
      (tab) => tab.contentType === 'worktree'
    )
    expect(starterTabs).toEqual([
      expect.objectContaining({ entityId: WORKER_ID, label: 'fix worker' })
    ])
    expect(worktreeTabs()).toHaveLength(0)
  })

  it('routes the worker tab open to the window owning the bot Home', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    const openBot = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('api', { ...window.api, ownership: { openBot } })
    try {
      setWindowOwnershipSnapshot({
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'workspace-window-2' }
      })

      expect(ensureBotWorkerTabInChatHome('home-chat', WORKER_ID)).toBe(false)
      expect(openBot).toHaveBeenCalledWith(
        expect.objectContaining({
          hostId: 'local',
          homeWorkspaceKey: HOME_KEY,
          botId: 'bot',
          target: { kind: 'workerTab', workspaceKey: WORKER_ID }
        })
      )
      expect(worktreeTabs()).toHaveLength(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('leaves the Home tab strip alone when another window owns the worker worktree', () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()
    setWindowOwnershipSnapshot({
      claims: [],
      ownerByWorkspace: { [workspaceIdentityOf('local', WORKER_ID)]: 'workspace-window-2' }
    })

    expect(ensureBotWorkerTabInChatHome('home-chat', WORKER_ID)).toBe(false)
    expect(worktreeTabs()).toHaveLength(0)
    expect(openThroughOwner).not.toHaveBeenCalled()
  })
})

describe('openWorkerDockRow', () => {
  it('opens the worker tab in the chat Home, keeps the Home chat, and reuses the tab on the next click', async () => {
    catalog.bots = [BOT]
    seedWorkerHome({ botOwner: null })
    drawThroughOwner()

    openWorkerDockRow(dockRow(), { kind: 'local' }, true, undefined, 'home-chat')
    expect(worktreeTabs()).toHaveLength(1)
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(
      worktreeTabs()[0]!.id
    )
    await Promise.resolve()
    expect(crewOpen).toHaveBeenCalledTimes(1)

    openWorkerDockRow(dockRow(), { kind: 'local' }, true, undefined, 'home-chat')
    await Promise.resolve()
    expect(worktreeTabs()).toHaveLength(1)
    expect(openThroughOwner).toHaveBeenCalledTimes(1)
    expect(homeTabs().some((tab) => tab.id === 'home-chat')).toBe(true)
  })
})
