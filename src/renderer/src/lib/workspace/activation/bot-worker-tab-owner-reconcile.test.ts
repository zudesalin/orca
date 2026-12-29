// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'

type CatalogBot = { id: string; hostId: string; folderWorkspaceId: string }
type ActivityCall = { target: RuntimeClientTarget; params: unknown }

const activity = vi.hoisted(
  (): {
    calls: ActivityCall[]
    respond: (target: unknown, params: unknown) => Promise<unknown>
  } => ({
    calls: [],
    respond: async (_target: unknown, _params: unknown) => ({ workspaces: {} })
  })
)
const catalog = vi.hoisted((): { bots: CatalogBot[]; groups: CatalogBot[] } => ({
  bots: [],
  groups: []
}))
const homes = vi.hoisted(
  (): {
    calls: ActivityCall[]
    respond: (target: unknown, params: unknown) => Promise<unknown>
  } => ({
    calls: [],
    respond: async (_target: unknown, _params: unknown) => ({ homes: {} })
  })
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeRpcCallModule>()
  const { runtimeRpcClientWithLayoutApply } =
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  const base = runtimeRpcClientWithLayoutApply({
    ...actual,
    callRuntimeRpc: vi.fn().mockResolvedValue({})
  })
  async function callRuntimeRpc<TResult>(
    target: Parameters<typeof actual.callRuntimeRpc>[0],
    method: RpcMethodName,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (method === 'orchestration.workerWorkspaceActivity') {
      activity.calls.push({ target, params })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test responder returns the worker activity result this mock is asked for.
      return (await activity.respond(target, params)) as TResult
    }
    if (method === 'orchestration.botWorkerHomes') {
      homes.calls.push({ target, params })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test responder returns the worker homes result this mock is asked for.
      return (await homes.respond(target, params)) as TResult
    }
    return base.callRuntimeRpc<TResult>(target, method, params, options)
  }
  return { ...base, callRuntimeRpc }
})
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)
vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBots: () => catalog.bots,
  subscribeToBotChanges: () => () => {}
}))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => catalog.groups }))

const { useAppStore } = await import('@/store')
const { _resetBotWorkerTabReconcileForTests, reconcileBotWorkerTabs } =
  await import('./bot-worker-tab-reconcile')
const { _resetBotWorkerTabLedgerForTests, markBotWorkerTabReopened, rememberBotWorkerTabLocation } =
  await import('./bot-worker-tab-ledger')
const { _resetBotWorkerHomeHintsForTests } = await import('./bot-worker-home-hints')

const HOME_ID = 'bot-ws'
const HOME_KEY = folderWorkspaceKey(HOME_ID)
const HOME_GROUP = 'home-group'
const BOT: CatalogBot = { id: 'bot', hostId: 'local', folderWorkspaceId: HOME_ID }
const STARTER_ID = 'starter-ws'
const STARTER_KEY = folderWorkspaceKey(STARTER_ID)
const WORKER_ID = 'repo-1::/tmp/worker'
let main: TabsDrawnFromMain | undefined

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

function workerTab(id: string, workspaceKey: string, label: string): Tab {
  return makeTab({
    id,
    worktreeId: HOME_KEY,
    groupId: HOME_GROUP,
    contentType: 'worktree',
    entityId: workspaceKey,
    label,
    executionHostId: 'local'
  })
}

function seedHome(tabs: Tab[], worktrees: ReturnType<typeof makeWorktree>[]): void {
  const home = makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' })
  useAppStore.setState({
    settings: null,
    ownLineageInstallationId: 'inst-1',
    folderWorkspaces: [
      home,
      makeFolderWorkspace({ id: STARTER_ID, folderPath: '/tmp/starter-home', name: 'Starter Home' })
    ],
    worktreesByRepo: { 'repo-1': worktrees },
    activeWorktreeId: HOME_KEY,
    activeWorkspaceKey: HOME_KEY,
    activeWorkspaceExecutionHostId: 'local',
    activeView: 'terminal',
    activeGroupIdByWorktree: { [HOME_KEY]: HOME_GROUP },
    unifiedTabsByWorktree: { [HOME_KEY]: tabs },
    groupsByWorktree: {
      [HOME_KEY]: [
        {
          id: HOME_GROUP,
          worktreeId: HOME_KEY,
          activeTabId: tabs[0]?.id ?? null,
          tabOrder: tabs.map((tab) => tab.id),
          recentTabIds: tabs[0] ? [tabs[0].id] : []
        }
      ]
    },
    layoutByWorktree: { [HOME_KEY]: { type: 'leaf', groupId: HOME_GROUP } }
  })
}

function homeTabs(): Tab[] {
  return useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []
}

function tabIds(): string[] {
  return homeTabs().map((tab) => tab.id)
}

function starterWorkerTabs(): Tab[] {
  return (useAppStore.getState().unifiedTabsByWorktree[STARTER_KEY] ?? []).filter(
    (tab) => tab.contentType === 'worktree'
  )
}

async function settleAndSync(): Promise<void> {
  await reconcileBotWorkerTabs()
  await main!.settle()
}

beforeEach(async () => {
  _resetBotWorkerTabLedgerForTests()
  _resetBotWorkerTabReconcileForTests()
  activity.calls = []
  activity.respond = async () => ({ workspaces: {} })
  homes.calls = []
  homes.respond = async () => ({ homes: {} })
  _resetBotWorkerHomeHintsForTests()
  catalog.bots = [BOT, { id: 'starter', hostId: 'local', folderWorkspaceId: STARTER_ID }]
  catalog.groups = []
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
})

afterEach(() => {
  main?.close()
  main = undefined
  _resetBotWorkerTabReconcileForTests()
  _resetBotWorkerTabLedgerForTests()
  _resetBotWorkerHomeHintsForTests()
  catalog.bots = []
  catalog.groups = []
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

async function openMisplacedWorkerHome(reopened: boolean): Promise<void> {
  const worker = makeWorktree({
    id: WORKER_ID,
    repoId: 'repo-1',
    path: '/tmp/fix-worker',
    displayName: 'fix worker'
  })
  const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
  const location = {
    workspaceKey: WORKER_ID,
    homeKey: HOME_KEY,
    homeHostId: 'local' as const,
    targetHostId: 'local' as const
  }
  rememberBotWorkerTabLocation(location)
  if (reopened) {
    markBotWorkerTabReopened(location, 'misplaced-tab')
  }
  seedHome([homeChat, workerTab('misplaced-tab', WORKER_ID, 'fix worker')], [worker])
  main = await drawTabsFromMain(useAppStore)
  homes.respond = async () => ({ homes: { [WORKER_ID]: STARTER_KEY } })
  activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })
  await settleAndSync()
}

describe('reconcileBotWorkerTabs Dispatch ownership', () => {
  it('closes an auto-opened worker tab in the wrong Home and opens it in the starter Home', async () => {
    await openMisplacedWorkerHome(false)

    expect(tabIds()).toEqual(['home-chat'])
    expect(
      layoutApplyTestTransport.mainModel?.workspaces[HOME_KEY]?.tabs.map((tab) => tab.id)
    ).toEqual(['home-chat'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs').flatMap((c) => c.tabIds)).toEqual([
      'misplaced-tab'
    ])
    expect(starterWorkerTabs()).toEqual([
      expect.objectContaining({ entityId: WORKER_ID, label: 'fix worker' })
    ])
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(HOME_KEY)
    expect(state.activeWorkspaceKey).toBe(HOME_KEY)
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
  })

  it('keeps a worker tab the user reopened in the wrong Home while opening the starter Home tab', async () => {
    await openMisplacedWorkerHome(true)

    expect(tabIds()).toEqual(['home-chat', 'misplaced-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
    expect(starterWorkerTabs()).toEqual([
      expect.objectContaining({ entityId: WORKER_ID, label: 'fix worker' })
    ])
    const state = useAppStore.getState()
    expect(state.activeWorktreeId).toBe(HOME_KEY)
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
  })

  it('opens another bot worker tab in the background without leaving the active workspace or chat', async () => {
    const starterGroup = 'starter-group'
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker',
      botOwner: { installationId: 'inst-1', botId: 'bot', how: 'created' }
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const starterChat = makeTab({
      id: 'starter-chat',
      worktreeId: STARTER_KEY,
      groupId: starterGroup
    })
    seedHome([homeChat], [worker])
    useAppStore.setState({
      activeWorktreeId: STARTER_KEY,
      activeWorkspaceKey: STARTER_KEY,
      activeGroupIdByWorktree: { [HOME_KEY]: HOME_GROUP, [STARTER_KEY]: starterGroup },
      unifiedTabsByWorktree: { [HOME_KEY]: [homeChat], [STARTER_KEY]: [starterChat] },
      groupsByWorktree: {
        [HOME_KEY]: useAppStore.getState().groupsByWorktree[HOME_KEY]!,
        [STARTER_KEY]: [
          {
            id: starterGroup,
            worktreeId: STARTER_KEY,
            activeTabId: 'starter-chat',
            tabOrder: ['starter-chat'],
            recentTabIds: ['starter-chat']
          }
        ]
      },
      layoutByWorktree: {
        [HOME_KEY]: { type: 'leaf', groupId: HOME_GROUP },
        [STARTER_KEY]: { type: 'leaf', groupId: starterGroup }
      }
    })
    main = await drawTabsFromMain(useAppStore)
    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    const state = useAppStore.getState()
    expect(homeTabs().filter((tab) => tab.contentType === 'worktree')).toHaveLength(1)
    expect(state.activeWorktreeId).toBe(STARTER_KEY)
    expect(state.activeWorkspaceKey).toBe(STARTER_KEY)
    expect(state.groupsByWorktree[STARTER_KEY]?.[0]?.activeTabId).toBe('starter-chat')
    expect(state.groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
  })
})
