// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { RpcMethodName } from '../../../../../shared/rpc-contract/rpc-params-catalog.generated'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { worktreeCatalogVersionKey } from '@/store/slices/worktrees/listing/worktree-catalog-version-state'
import { layoutApplyTestTransport } from '@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture'
import { loadMainLayoutModel } from '@/runtime/workspace-layout/testing/main-loaded-layout-frames.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { loadWorkspaceLayout } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { parseWorkspaceSessionSalvaging } from '../../../../../shared/workspace-session/workspace-session-salvage'
import { buildWorkspaceSessionPayload } from '@/lib/workspace/persistence/workspace-session'
import { setWindowOwnershipSnapshot } from '../ownership/window-ownership-client'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'

type CatalogBot = { id: string; hostId: string; folderWorkspaceId: string }

type ActivityCall = {
  target: RuntimeClientTarget
  params: unknown
}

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
const {
  _resetBotWorkerTabReconcileForTests,
  installBotWorkerTabReconcile,
  reconcileBotWorkerTabs
} = await import('./bot-worker-tab-reconcile')
const {
  _resetBotWorkerTabLedgerForTests,
  isBotWorkerTabDismissed,
  isBotWorkerTabReopened,
  markBotWorkerTabDismissed,
  markBotWorkerTabReopened,
  rememberBotWorkerTabLocation
} = await import('./bot-worker-tab-ledger')
const { _resetBotWorkerHomeHintsForTests } = await import('./bot-worker-home-hints')

const HOME_ID = 'bot-ws'
const HOME_KEY = folderWorkspaceKey(HOME_ID)
const HOME_GROUP = 'home-group'
const BOT: CatalogBot = { id: 'bot', hostId: 'local', folderWorkspaceId: HOME_ID }
const WORKER_ID = 'repo-1::/tmp/worker'
const WORKER_B_ID = 'repo-1::/tmp/worker-b'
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

function makeBotWorker(id: string, displayName: string) {
  return makeWorktree({
    id,
    repoId: 'repo-1',
    path: `/tmp/${displayName}`,
    displayName,
    botOwner: { installationId: 'inst-1', botId: 'bot', how: 'created' }
  })
}

function seedHome({
  tabs,
  worktrees = [makeBotWorker(WORKER_ID, 'fix worker')],
  folderWorkspaces
}: {
  tabs: Tab[]
  worktrees?: ReturnType<typeof makeWorktree>[]
  folderWorkspaces?: ReturnType<typeof makeFolderWorkspace>[]
}) {
  const home = makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' })
  useAppStore.setState({
    settings: null,
    ownLineageInstallationId: 'inst-1',
    folderWorkspaces: folderWorkspaces ?? [home],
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

function confirmCatalogAbsence(repoId = 'repo-1') {
  useAppStore.setState({
    workspaceSessionReady: true,
    repos: [{ ...TEST_REPO, id: repoId, executionHostId: 'local' }],
    detectedWorktreesByRepo: {
      [repoId]: { repoId, authoritative: true, source: 'git', worktrees: [] }
    },
    worktreeCatalogAuthorityByRepoHost: {
      [worktreeCatalogVersionKey(repoId, 'local')]: { executionHostId: 'local' }
    }
  })
}

function savedHomeTabIds(): string[] {
  const saved = saveWorkspaceLayout({
    ...loadWorkspaceLayout(
      LOCAL_EXECUTION_HOST_ID,
      buildWorkspaceSessionPayload(useAppStore.getState()),
      nameBasedLoadContext()
    ),
    layout: layoutApplyTestTransport.mainModel!
  })
  const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
  if (!parsed.ok) {
    return []
  }
  return parsed.value.unifiedTabs?.[HOME_KEY]?.map((tab) => tab.id) ?? []
}

function homeTabs(): Tab[] {
  return useAppStore.getState().unifiedTabsByWorktree[HOME_KEY] ?? []
}

function tabIds(): string[] {
  return homeTabs().map((tab) => tab.id)
}

function mainWorkspaceTabIds(): string[] {
  const workspace = layoutApplyTestTransport.mainModel?.workspaces[HOME_KEY]
  return workspace?.tabs.map((tab) => tab.id) ?? []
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
  catalog.bots = [BOT]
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

async function openHome(tabs: Tab[], options?: Omit<Parameters<typeof seedHome>[0], 'tabs'>) {
  seedHome({ tabs, ...options })
  main = await drawTabsFromMain(useAppStore)
}

describe('reconcileBotWorkerTabs', () => {
  it('closes settled worker tabs through the layout owner, including duplicates, and keeps Home chat', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([
      homeChat,
      workerTab('worker-tab', WORKER_ID, 'fix worker'),
      workerTab('worker-tab-copy', WORKER_ID, 'fix worker')
    ])
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs').flatMap((c) => c.tabIds)).toEqual([
      'worker-tab',
      'worker-tab-copy'
    ])
    const group = useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]
    expect(group?.tabOrder).toEqual(['home-chat'])
    expect(group?.activeTabId).toBe('home-chat')
    expect(isBotWorkerTabDismissed(WORKER_ID, HOME_KEY)).toBe(false)
    expect(useAppStore.getState().worktreesByRepo['repo-1']).toHaveLength(1)
    expect(activity.calls).toEqual([
      {
        target: { kind: 'local' },
        params: { workspaces: [WORKER_ID] }
      }
    ])

    // A repeated reconcile after the frame is a no-op and the persisted layout stays clean.
    const closesBefore = layoutApplyTestTransport.sentOfType('closeTabs').length
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(closesBefore)
  })

  it('auto-opens and activates a Home worker tab for an active worker started from the bot chat via the CLI', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/host-grouped-sidebars',
      displayName: 'host-grouped-sidebars'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat], { worktrees: [worker] })
    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    const worktreeTabs = homeTabs().filter((tab) => tab.contentType === 'worktree')
    expect(worktreeTabs).toHaveLength(1)
    expect(worktreeTabs[0]).toMatchObject({
      entityId: WORKER_ID,
      label: 'host-grouped-sidebars',
      groupId: HOME_GROUP,
      executionHostId: 'local'
    })
    expect(mainWorkspaceTabIds()).toContain(worktreeTabs[0]!.id)
    expect(homeTabs().some((tab) => tab.id === 'home-chat')).toBe(true)
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe(
      worktreeTabs[0]!.id
    )
    expect(useAppStore.getState().activeWorktreeId).toBe(HOME_KEY)
    expect(homes.calls).toEqual([{ target: { kind: 'local' }, params: {} }])
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toEqual([
      expect.objectContaining({ targetWorkspaceId: WORKER_ID, groupId: HOME_GROUP })
    ])

    await settleAndSync()
    expect(homeTabs().filter((tab) => tab.contentType === 'worktree')).toHaveLength(1)
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toHaveLength(1)
  })

  it('reuses an existing Home worker tab, repairs a blank label, and leaves the selection alone', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const existing = workerTab('cli-tab', WORKER_ID, '')
    await openHome([homeChat, existing], { worktrees: [worker] })
    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'cli-tab'])
    expect(homeTabs().find((tab) => tab.id === 'cli-tab')?.label).toBe('fix worker')
    expect(useAppStore.getState().groupsByWorktree[HOME_KEY]?.[0]?.activeTabId).toBe('home-chat')
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toHaveLength(0)

    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat', 'cli-tab'])
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toHaveLength(0)
  })

  it('opens the worker only in the Home the host names, never in another Home', async () => {
    catalog.bots = [BOT, { id: 'other-bot', hostId: 'local', folderWorkspaceId: 'other-ws' }]
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const otherKey = folderWorkspaceKey('other-ws')
    await openHome([homeChat], {
      worktrees: [worker],
      folderWorkspaces: [
        makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' }),
        makeFolderWorkspace({ id: 'other-ws', folderPath: '/tmp/other-home', name: 'Other Home' })
      ]
    })
    homes.respond = async () => ({ homes: { [WORKER_ID]: otherKey } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
    expect(
      useAppStore
        .getState()
        .unifiedTabsByWorktree[otherKey]?.filter((tab) => tab.contentType === 'worktree') ?? []
    ).toEqual([expect.objectContaining({ entityId: WORKER_ID, label: 'fix worker' })])
  })

  it('never opens a Home worker tab when discovery names an ordinary folder', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const ordinary = makeFolderWorkspace({
      id: 'plain-folder',
      folderPath: '/tmp/plain',
      name: 'Plain'
    })
    await openHome([homeChat], {
      worktrees: [worker],
      folderWorkspaces: [
        makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' }),
        ordinary
      ]
    })
    homes.respond = async () => ({ homes: { [WORKER_ID]: folderWorkspaceKey('plain-folder') } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toHaveLength(0)
  })

  it('skips auto-opening when the Home or the worker worktree belongs to another window', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat], { worktrees: [worker] })
    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf('local', HOME_KEY)]: 'workspace-window-2' }
      },
      { hydrated: true }
    )
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])

    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: { [workspaceIdentityOf('local', WORKER_ID)]: 'workspace-window-2' }
      },
      { hydrated: true }
    )
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])
    expect(layoutApplyTestTransport.sentOfType('openWorktreeTab')).toHaveLength(0)
  })

  it('honors a user dismissal while the worker runs and reopens after a later run starts', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat], { worktrees: [worker] })
    markBotWorkerTabDismissed(WORKER_ID, HOME_KEY, 'local')
    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])
    expect(isBotWorkerTabDismissed(WORKER_ID, HOME_KEY)).toBe(true)

    homes.respond = async () => ({ homes: {} })
    activity.respond = async () => ({ workspaces: {} })
    await settleAndSync()
    expect(isBotWorkerTabDismissed(WORKER_ID, HOME_KEY)).toBe(false)

    homes.respond = async () => ({ homes: { [WORKER_ID]: HOME_KEY } })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })
    await settleAndSync()
    expect(homeTabs().filter((tab) => tab.contentType === 'worktree')).toHaveLength(1)
  })

  it('leaves workers the host does not report active closed', async () => {
    const worker = makeWorktree({
      id: WORKER_ID,
      repoId: 'repo-1',
      path: '/tmp/fix-worker',
      displayName: 'fix worker'
    })
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat], { worktrees: [worker] })
    homes.respond = async () => ({ homes: {} })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
  })

  it('marks a user-closed Home worker tab as dismissed so syncing leaves it closed', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])

    useAppStore.getState().closeUnifiedTab('worker-tab')
    await main!.settle()

    expect(isBotWorkerTabDismissed(WORKER_ID, HOME_KEY)).toBe(true)
  })

  it('keeps active worker tabs and closes bot-owned tabs with no recorded dispatch', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const activeTab = workerTab('active-tab', WORKER_ID, 'active worker')
    const noDispatchTab = workerTab('no-dispatch-tab', WORKER_B_ID, 'orphan worker')
    await openHome([homeChat, activeTab, noDispatchTab], {
      worktrees: [makeBotWorker(WORKER_ID, 'active'), makeBotWorker(WORKER_B_ID, 'orphan')]
    })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'active-tab'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat', 'active-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs').flatMap((c) => c.tabIds)).toEqual([
      'no-dispatch-tab'
    ])
  })

  it('closes an ordinary deleted worktree tab with no dispatch record once the catalog confirms absence', async () => {
    catalog.bots = []
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const deletedKey = 'repo-1::/tmp/jaeger'
    await openHome([homeChat, workerTab('chore-tab', deletedKey, 'Chore new child worktree')], {
      worktrees: []
    })
    confirmCatalogAbsence()

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat'])
    expect(activity.calls).toHaveLength(0)
    expect(layoutApplyTestTransport.sentOfType('closeTabs').flatMap((c) => c.tabIds)).toEqual([
      'chore-tab'
    ])
    expect(savedHomeTabIds()).toEqual(['home-chat'])
  })

  it('keeps ordinary worktree tabs whose worktree still exists', async () => {
    catalog.bots = []
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const liveKey = 'repo-1::/tmp/live'
    await openHome(
      [
        homeChat,
        workerTab('live-tab', liveKey, 'keep me'),
        workerTab('deleted-tab', 'repo-1::/tmp/gone', 'Chore new child worktree')
      ],
      { worktrees: [makeWorktree({ id: liveKey, repoId: 'repo-1', path: '/tmp/live' })] }
    )
    confirmCatalogAbsence()

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'live-tab'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat', 'live-tab'])
  })

  it('leaves deleted worktree tabs claimed by another window untouched', async () => {
    catalog.bots = []
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const deletedKey = 'repo-1::/tmp/jaeger'
    await openHome([homeChat, workerTab('chore-tab', deletedKey, 'Chore new child worktree')], {
      worktrees: []
    })
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: {},
        splitByWorkspace: {
          [workspaceIdentityOf('local', HOME_KEY)]: [
            { windowKey: 'workspace-window-2', tabIds: ['chore-tab'] }
          ]
        }
      },
      { hydrated: true }
    )
    confirmCatalogAbsence()

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'chore-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
  })

  it('drops leftover tabs inside a deleted worktree workspace after restart', async () => {
    catalog.bots = []
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const deletedKey = 'repo-1::/tmp/jaeger'
    await openHome([homeChat, workerTab('chore-tab', deletedKey, 'Chore new child worktree')], {
      worktrees: []
    })
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [deletedKey]: [
          makeTab({
            id: 'gone-chat',
            worktreeId: deletedKey,
            groupId: 'gone-group',
            contentType: 'agent-session',
            entityId: 'session-1',
            label: 'Chat'
          }),
          makeTab({
            id: 'gone-terminal',
            worktreeId: deletedKey,
            groupId: 'gone-group',
            contentType: 'terminal',
            entityId: 'pty-1',
            label: 'Terminal'
          })
        ]
      },
      groupsByWorktree: {
        ...state.groupsByWorktree,
        [deletedKey]: [
          {
            id: 'gone-group',
            worktreeId: deletedKey,
            activeTabId: 'gone-chat',
            tabOrder: ['gone-chat', 'gone-terminal'],
            recentTabIds: ['gone-chat']
          }
        ]
      },
      layoutByWorktree: {
        ...state.layoutByWorktree,
        [deletedKey]: { type: 'leaf', groupId: 'gone-group' }
      },
      activeGroupIdByWorktree: {
        ...state.activeGroupIdByWorktree,
        [deletedKey]: 'gone-group'
      }
    }))
    confirmCatalogAbsence()

    await settleAndSync()

    expect(useAppStore.getState().unifiedTabsByWorktree[deletedKey]).toBeUndefined()
    expect(tabIds()).toEqual(['home-chat'])
  })

  it('reconciles a deleted worktree tab when the catalog authority arrives after install', async () => {
    catalog.bots = []
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const deletedKey = 'repo-1::/tmp/jaeger'
    await openHome([homeChat, workerTab('chore-tab', deletedKey, 'Chore new child worktree')], {
      worktrees: []
    })
    useAppStore.setState({
      workspaceSessionReady: true,
      repos: [{ ...TEST_REPO, id: 'repo-1', executionHostId: 'local' }],
      detectedWorktreesByRepo: {
        'repo-1': { repoId: 'repo-1', authoritative: true, source: 'git', worktrees: [] }
      },
      worktreeCatalogAuthorityByRepoHost: {}
    })
    const uninstall = installBotWorkerTabReconcile()
    try {
      await new Promise((resolve) => setTimeout(resolve, 120))
      expect(tabIds()).toEqual(['home-chat', 'chore-tab'])
      useAppStore.setState({
        worktreeCatalogAuthorityByRepoHost: {
          [worktreeCatalogVersionKey('repo-1', 'local')]: { executionHostId: 'local' }
        }
      })
      await vi.waitFor(
        () =>
          expect(
            layoutApplyTestTransport.sentOfType('closeTabs').flatMap((c) => c.tabIds)
          ).toContain('chore-tab'),
        { timeout: 1_000 }
      )
      await main!.settle()
      expect(tabIds()).toEqual(['home-chat'])
    } finally {
      uninstall()
    }
  })

  it('respects an explicit reopen until the workspace is active again, and persists the closed state', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])
    const location = {
      workspaceKey: WORKER_ID,
      homeKey: HOME_KEY,
      homeHostId: 'local' as const,
      targetHostId: 'local' as const
    }
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })
    await settleAndSync()

    markBotWorkerTabReopened(location, 'worker-tab')
    expect(isBotWorkerTabReopened(WORKER_ID, HOME_KEY, 'worker-tab')).toBe(true)
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat', 'worker-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)

    // Another active run clears the reopen protection, so its later settle closes the tab again.
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })
    await settleAndSync()
    expect(isBotWorkerTabReopened(WORKER_ID, HOME_KEY, 'worker-tab')).toBe(false)
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat'])
  })

  it('persists the closed worker tabs so a reload does not revive them', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat'])

    const saved = saveWorkspaceLayout({
      ...loadWorkspaceLayout(
        LOCAL_EXECUTION_HOST_ID,
        buildWorkspaceSessionPayload(useAppStore.getState()),
        nameBasedLoadContext()
      ),
      layout: layoutApplyTestTransport.mainModel!
    })
    const parsed = parseWorkspaceSessionSalvaging(JSON.parse(JSON.stringify(saved)))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) {
      return
    }
    expect(parsed.value.unifiedTabs?.[HOME_KEY]?.map((tab) => tab.id) ?? []).toEqual(['home-chat'])

    const restoredModel = loadMainLayoutModel(LOCAL_EXECUTION_HOST_ID, parsed.value)
    expect(restoredModel.workspaces[HOME_KEY]?.tabs.map((tab) => tab.id) ?? []).toEqual([
      'home-chat'
    ])
  })

  it('leaves tabs claimed by another window untouched', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])
    setWindowOwnershipSnapshot(
      {
        claims: [],
        ownerByWorkspace: {},
        splitByWorkspace: {
          [workspaceIdentityOf('local', HOME_KEY)]: [
            { windowKey: 'workspace-window-2', tabIds: ['worker-tab'] }
          ]
        }
      },
      { hydrated: true }
    )
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'settled' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'worker-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
  })

  it('closes a deleted worker tab from its remembered Home and calls each transport separately', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const deletedKey = 'repo-1::/tmp/deleted-worker'
    const homeHost = makeFolderWorkspace({ id: HOME_ID, folderPath: '/tmp/home', name: 'Bot Home' })
    rememberBotWorkerTabLocation({
      workspaceKey: deletedKey,
      homeKey: HOME_KEY,
      homeHostId: 'local',
      targetHostId: 'runtime:env-1'
    })
    await openHome(
      [
        homeChat,
        workerTab('deleted-tab', deletedKey, 'deleted worker'),
        workerTab('local-tab', WORKER_ID, 'fix worker')
      ],
      { folderWorkspaces: [homeHost], worktrees: [makeBotWorker(WORKER_ID, 'fix worker')] }
    )
    activity.respond = async (_target, params) => {
      const workspaces =
        typeof params === 'object' &&
        params !== null &&
        'workspaces' in params &&
        Array.isArray(params.workspaces)
          ? params.workspaces.filter(
              (workspace): workspace is string => typeof workspace === 'string'
            )
          : []
      return {
        workspaces: Object.fromEntries(workspaces.map((workspace) => [workspace, 'settled']))
      }
    }

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat'])
    expect(activity.calls).toEqual([
      {
        target: { kind: 'environment', environmentId: 'env-1' },
        params: { workspaces: [deletedKey] }
      },
      { target: { kind: 'local' }, params: { workspaces: [WORKER_ID] } }
    ])
  })

  it('keeps tabs when the host does not support activity or answers malformed data', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])
    activity.respond = async () => {
      throw new Error('method_not_found')
    }

    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat', 'worker-tab'])

    activity.respond = async () => ({ workspaces: 'settled' })
    await settleAndSync()
    expect(tabIds()).toEqual(['home-chat', 'worker-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
  })

  it('reconciles when installed and stops after its cleanup', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    await openHome([homeChat, workerTab('worker-tab', WORKER_ID, 'fix worker')])
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })
    const uninstall = installBotWorkerTabReconcile()
    try {
      await vi.waitFor(() => expect(activity.calls.length).toBeGreaterThan(0), { timeout: 1_000 })

      // Change a watched input; the debounced subscriber runs another pass.
      const before = activity.calls.length
      useAppStore.setState((state) => ({
        unifiedTabsByWorktree: {
          ...state.unifiedTabsByWorktree,
          [HOME_KEY]: state.unifiedTabsByWorktree[HOME_KEY] ?? []
        }
      }))
      await vi.waitFor(() => expect(activity.calls.length).toBeGreaterThan(before), {
        timeout: 1_000
      })
    } finally {
      uninstall()
    }
    const afterUninstall = activity.calls.length
    useAppStore.setState((state) => ({
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [HOME_KEY]: [...(state.unifiedTabsByWorktree[HOME_KEY] ?? [])]
      }
    }))
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(activity.calls.length).toBe(afterUninstall)
  })
})
