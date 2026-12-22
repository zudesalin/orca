import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { createGlobalSettingsFixture } from '../../../../../shared/settings/global-settings-test-fixture'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import { openBotWorkerInHomeTab, resolveBotWorkerHome } from './bot-worker-home-tab'

type CatalogBot = { id: string; hostId: string; folderWorkspaceId: string }
type CatalogGroup = CatalogBot

const BOT: CatalogBot = { id: 'bot', hostId: 'local', folderWorkspaceId: 'bot-ws' }
const catalog = vi.hoisted((): { bots: CatalogBot[]; groups: CatalogGroup[] } => ({
  bots: [],
  groups: []
}))
const openThroughOwner = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => catalog.bots }))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => catalog.groups }))
vi.mock('@/runtime/workspace-layout/intents/layout-owner-content-tab-open', () => ({
  openContentTabThroughLayoutOwner: openThroughOwner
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
  activeTabId = 'home-chat'
}: {
  botOwner?: {
    installationId: string
    botId: string
    how: 'created' | 'handed-over'
    released?: true
  }
  botEnabled?: boolean
  tabs?: Tab[]
  activeTabId?: string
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
    folderWorkspaces: [home],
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

function activateHomeSpy() {
  return vi.fn(() => ({ opened: { primaryTabId: null } }))
}

afterEach(() => {
  catalog.bots = []
  catalog.groups = []
  openThroughOwner.mockReset()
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
