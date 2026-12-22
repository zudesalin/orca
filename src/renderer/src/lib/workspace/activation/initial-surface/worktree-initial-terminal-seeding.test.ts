import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { makeTab as makeTerminalTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import {
  createMockStore,
  registerWorktreeActivationReset
} from '../worktree-activation.test-fixture'
import {
  ensureWorktreeHasInitialTerminal,
  reseedGatedEmptyWorkspace
} from './worktree-initial-terminal-seeding'
import { shouldSeedDefaultSurface } from './automatic-default-surface'

const REPO_ID = 'repo-1'
const WORKTREE_ID = `${REPO_ID}::C:/work/feature`

describe('default surface for a failed-delete leftover', () => {
  registerWorktreeActivationReset()
  const { activeWorktreeId, activeWorkspaceExecutionHostId } = useAppStore.getState()
  afterEach(() => {
    useAppStore.setState({ activeWorktreeId, activeWorkspaceExecutionHostId })
  })

  it('does not seed a shell whose cwd would lock the folder awaiting a delete retry', () => {
    useAppStore.setState({
      activeWorktreeId: WORKTREE_ID,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreesByRepo: {
        [REPO_ID]: [
          makeWorktree({
            id: WORKTREE_ID,
            repoId: REPO_ID,
            path: 'C:/work/feature',
            removalError: 'C:/work/feature is open in another program.'
          })
        ]
      }
    })
    const store = createMockStore()

    const tabId = ensureWorktreeHasInitialTerminal(
      store,
      WORKTREE_ID,
      undefined,
      undefined,
      undefined,
      undefined,
      { reseedEmptiedWorkspace: true }
    )

    expect(tabId).toBeNull()
    expect(shouldSeedDefaultSurface(WORKTREE_ID, 0)).toBe(false)
  })
})

describe('reseed while a workspace is shown as a Home tab', () => {
  const initial = useAppStore.getState()

  afterEach(() => {
    vi.restoreAllMocks()
    useAppStore.setState(initial, true)
  })

  it('keeps seeding after an empty gate while the workspace is embedded in another active Home', () => {
    const homeKey = 'folder:home'
    const embeddedWorkerId = `${REPO_ID}::C:/work/embedded`
    const worker = makeWorktree({ id: embeddedWorkerId, repoId: REPO_ID, path: 'C:/work/embedded' })
    const seededTab = makeTerminalTab({ id: 'seeded-tab', worktreeId: embeddedWorkerId })
    const createTab = vi.fn<AppState['createTab']>(() => seededTab)
    const reconcile = vi.fn<AppState['reconcileWorktreeTabModel']>(() => ({
      renderableTabCount: 0,
      activeRenderableTabId: null
    }))
    const setActiveTab = vi.fn<AppState['setActiveTab']>()
    useAppStore.setState({
      activeWorktreeId: homeKey,
      activeWorkspaceExecutionHostId: LOCAL_EXECUTION_HOST_ID,
      worktreesByRepo: { [REPO_ID]: [worker] },
      unifiedTabsByWorktree: {
        [homeKey]: [
          {
            id: 'worker-tab',
            entityId: embeddedWorkerId,
            groupId: 'home-group',
            worktreeId: homeKey,
            executionHostId: LOCAL_EXECUTION_HOST_ID,
            contentType: 'worktree',
            label: 'Worker',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1_000
          }
        ]
      },
      tabsByWorktree: {},
      createTab,
      reconcileWorktreeTabModel: reconcile,
      setActiveTab
    })

    reseedGatedEmptyWorkspace(embeddedWorkerId, {
      callerProvidesSurface: false,
      seedUserDefaultSurface: false,
      embeddedIn: homeKey
    })

    expect(createTab).toHaveBeenCalledWith(
      embeddedWorkerId,
      undefined,
      undefined,
      expect.objectContaining({ pendingActivationSpawn: true })
    )
    expect(setActiveTab).toHaveBeenCalledWith('seeded-tab')

    createTab.mockClear()
    useAppStore.setState({
      unifiedTabsByWorktree: { [homeKey]: [] }
    })
    reseedGatedEmptyWorkspace(embeddedWorkerId, {
      callerProvidesSurface: false,
      seedUserDefaultSurface: false,
      embeddedIn: homeKey
    })
    expect(createTab).not.toHaveBeenCalled()
  })
})
