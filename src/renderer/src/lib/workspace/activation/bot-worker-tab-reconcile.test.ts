// @vitest-environment happy-dom
import type * as RuntimeRpcCallModule from '@/runtime/rpc/calls/runtime-rpc-call'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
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
    method: string,
    params?: unknown,
    options?: Parameters<typeof actual.callRuntimeRpc>[3]
  ): Promise<TResult> {
    if (method === 'orchestration.workerWorkspaceActivity') {
      activity.calls.push({ target, params })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test responder returns the worker activity result this mock is asked for.
      return (await activity.respond(target, params)) as TResult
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
  isBotWorkerTabReopened,
  markBotWorkerTabReopened,
  rememberBotWorkerTabLocation
} = await import('./bot-worker-tab-ledger')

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
  catalog.bots = [BOT]
  catalog.groups = []
  setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: true })
})

afterEach(() => {
  main?.close()
  main = undefined
  _resetBotWorkerTabReconcileForTests()
  _resetBotWorkerTabLedgerForTests()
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

  it('keeps tabs for active workers and for workspaces the host cannot classify', async () => {
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: HOME_GROUP })
    const activeTab = workerTab('active-tab', WORKER_ID, 'active worker')
    const unknownTab = workerTab('unknown-tab', WORKER_B_ID, 'unknown worker')
    await openHome([homeChat, activeTab, unknownTab], {
      worktrees: [makeBotWorker(WORKER_ID, 'active'), makeBotWorker(WORKER_B_ID, 'unknown')]
    })
    activity.respond = async () => ({ workspaces: { [WORKER_ID]: 'active' } })

    await settleAndSync()

    expect(tabIds()).toEqual(['home-chat', 'active-tab', 'unknown-tab'])
    expect(mainWorkspaceTabIds()).toEqual(['home-chat', 'active-tab', 'unknown-tab'])
    expect(layoutApplyTestTransport.sentOfType('closeTabs')).toHaveLength(0)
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
