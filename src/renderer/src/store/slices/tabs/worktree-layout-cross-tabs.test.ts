import { describe, expect, it } from 'vitest'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { createTestStore, seedStore } from '../../testing/app-store-test-fixture'

const HOME_KEY = folderWorkspaceKey('project')
const REMOVED_ID = 'repo-1::/tmp/chore'
const KEPT_ID = 'repo-1::/tmp/keep'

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

function seedCrossTabs(createStore: typeof createTestStore, seed: typeof seedStore) {
  const store = createStore()
  const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: 'home-group' })
  const removedTab = makeTab({
    id: 'chore-tab',
    worktreeId: HOME_KEY,
    groupId: 'home-group',
    contentType: 'worktree',
    entityId: REMOVED_ID,
    label: 'Chore new child worktree'
  })
  const keptTab = makeTab({
    id: 'kept-tab',
    worktreeId: HOME_KEY,
    groupId: 'home-group',
    contentType: 'worktree',
    entityId: KEPT_ID,
    label: 'keep me'
  })
  const removedWorkspaceTab = makeTab({
    id: 'inside-tab',
    worktreeId: REMOVED_ID,
    groupId: 'removed-group',
    contentType: 'terminal',
    entityId: 'pty-1',
    label: 'Terminal'
  })
  seed(store, {
    workspaceSessionReady: true,
    activeWorktreeId: HOME_KEY,
    activeWorkspaceKey: HOME_KEY,
    activeTabId: 'chore-tab',
    activeGroupIdByWorktree: { [HOME_KEY]: 'home-group', [REMOVED_ID]: 'removed-group' },
    unifiedTabsByWorktree: {
      [HOME_KEY]: [homeChat, removedTab, keptTab],
      [REMOVED_ID]: [removedWorkspaceTab]
    },
    groupsByWorktree: {
      [HOME_KEY]: [
        {
          id: 'home-group',
          worktreeId: HOME_KEY,
          activeTabId: 'chore-tab',
          tabOrder: ['home-chat', 'chore-tab', 'kept-tab'],
          recentTabIds: ['chore-tab']
        }
      ],
      [REMOVED_ID]: [
        {
          id: 'removed-group',
          worktreeId: REMOVED_ID,
          activeTabId: 'inside-tab',
          tabOrder: ['inside-tab'],
          recentTabIds: ['inside-tab']
        }
      ]
    },
    layoutByWorktree: {
      [HOME_KEY]: { type: 'leaf', groupId: 'home-group' },
      [REMOVED_ID]: { type: 'leaf', groupId: 'removed-group' }
    }
  })
  return store
}

describe('cross-workspace worktree tabs on removal', () => {
  it('drops referencing worktree tabs, group order, and persisted layout when a worktree is purged', async () => {
    await import('@/store/index')
    const { createTestStore: createStore, seedStore: seed } =
      await import('../../testing/app-store-test-fixture')
    const { buildWorkspaceSessionPayload } =
      await import('@/lib/workspace/persistence/workspace-session')
    const store = seedCrossTabs(createStore, seed)

    store.getState().purgeWorktreeTerminalState([REMOVED_ID])

    const state = store.getState()
    expect(state.unifiedTabsByWorktree[HOME_KEY]?.map((tab) => tab.id)).toEqual([
      'home-chat',
      'kept-tab'
    ])
    expect(state.unifiedTabsByWorktree[REMOVED_ID]).toBeUndefined()
    const group = state.groupsByWorktree[HOME_KEY]?.[0]
    expect(group?.tabOrder).toEqual(['home-chat', 'kept-tab'])
    expect(group?.activeTabId).toBe('home-chat')
    expect(group?.recentTabIds).toEqual([])
    expect(state.activeTabId).not.toBe('chore-tab')
    expect(
      buildWorkspaceSessionPayload(state).unifiedTabs?.[HOME_KEY]?.map((tab) => tab.id)
    ).toEqual(['home-chat', 'kept-tab'])
  })

  it('drops folder and prefixed worktree references when those workspaces are removed', async () => {
    await import('@/store/index')
    const { createTestStore: createStore, seedStore: seed } =
      await import('../../testing/app-store-test-fixture')
    const store = createStore()
    const homeChat = makeTab({ id: 'home-chat', worktreeId: HOME_KEY, groupId: 'home-group' })
    const folderTab = makeTab({
      id: 'folder-tab',
      worktreeId: HOME_KEY,
      groupId: 'home-group',
      contentType: 'worktree',
      entityId: folderWorkspaceKey('gone-folder'),
      label: 'Deleted folder'
    })
    const prefixedTab = makeTab({
      id: 'prefixed-tab',
      worktreeId: HOME_KEY,
      groupId: 'home-group',
      contentType: 'worktree',
      entityId: `worktree:${REMOVED_ID}`,
      label: 'Deleted worktree'
    })
    seed(store, {
      workspaceSessionReady: true,
      unifiedTabsByWorktree: { [HOME_KEY]: [homeChat, folderTab, prefixedTab] },
      groupsByWorktree: {
        [HOME_KEY]: [
          {
            id: 'home-group',
            worktreeId: HOME_KEY,
            activeTabId: 'prefixed-tab',
            tabOrder: ['home-chat', 'folder-tab', 'prefixed-tab'],
            recentTabIds: ['folder-tab', 'prefixed-tab']
          }
        ]
      },
      layoutByWorktree: { [HOME_KEY]: { type: 'leaf', groupId: 'home-group' } }
    })

    store.getState().purgeWorktreeTerminalState([folderWorkspaceKey('gone-folder'), REMOVED_ID])

    const state = store.getState()
    expect(state.unifiedTabsByWorktree[HOME_KEY]?.map((tab) => tab.id)).toEqual(['home-chat'])
    const group = state.groupsByWorktree[HOME_KEY]?.[0]
    expect(group?.tabOrder).toEqual(['home-chat'])
    expect(group?.activeTabId).toBe('home-chat')
    expect(group?.recentTabIds).toEqual([])
  })
})
