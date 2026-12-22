// @vitest-environment happy-dom
// A chat worker's finish raises no unread and has no PTY, so it must stamp Recent itself (#50660).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  NO_ACTIVITY_STAMPS,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import type { StructuredAgentSessionTurnCompletionListener } from '@/runtime/native-chat/status/structured-agent-session-turn-completion-feed'
import {
  chatPaneKey,
  structuredAgentSessionTabId
} from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { StructuredAgentSessionAttentionBridge } from './StructuredAgentSessionAttentionBridge'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { markBotHomeRead } from '@/lib/bot-read-marks'

const listeners = new Set<StructuredAgentSessionTurnCompletionListener>()
vi.mock('@/runtime/native-chat/status/structured-agent-session-turn-completion-feed', () => ({
  getStructuredAgentSessionTurnCompletionFeed: () => ({
    activate: () => () => {},
    subscribe: (listener: StructuredAgentSessionTurnCompletionListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
}))
// Delivery is the OS notification IPC.
vi.mock('@/attention/agent-attention-notification-delivery', () => ({
  deliverAgentAttentionNotification: () => {},
  readAgentAttentionNotificationSound: () => undefined
}))
// A bot's catalog reads its groups and own chats from its host.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) => {
    if (method === 'bots.groups.list') {
      return { groups: [] }
    }
    if (method === 'bots.chats.own') {
      return { chats: {} }
    }
    throw new Error(`no ${method}`)
  }
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function complete(sessionId: string, completedAt: number): void {
  for (const listener of listeners) {
    listener({
      type: 'completion',
      completion: {
        scope: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'repo::/a',
          workspaceKind: 'git-worktree'
        },
        sessionId,
        turnId: `turn-${completedAt}`,
        outcome: 'success',
        completedAt
      }
    })
  }
}

function mountWorker(executionHostId: ExecutionHostId): () => number | undefined {
  const worker = makeStructuredChatTab({
    id: structuredAgentSessionTabId('worker-session'),
    entityId: 'worker-session',
    worktreeId: 'repo::/a',
    executionHostId
  })
  const contexts = {
    [chatPaneKey(worker.entityId)]: {
      taskId: 'task',
      dispatchId: 'dispatch',
      parentPaneKey: 'coordinator-pane'
    }
  }
  useAppStore.setState({
    activeWorktreeId: 'repo::/b',
    worktreeActivityStamps: NO_ACTIVITY_STAMPS,
    worktreesByRepo: {
      repo: [
        makeWorktree({ id: 'repo::/a', repoId: 'repo', lastActivityAt: 1 }),
        makeWorktree({ id: 'repo::/b', repoId: 'repo', lastActivityAt: 2 })
      ]
    },
    unifiedTabsByWorktree: {
      'repo::/a': [worker]
    },
    runtimeAgentOrchestrationByPaneKey: {},
    remoteAgentOrchestrationByHost: {}
  })
  // Through the store action, so a host's worker context lands in that host's map as it does live.
  useAppStore.getState().setRuntimeAgentOrchestrationByPaneKey(contexts, executionHostId)
  render(<StructuredAgentSessionAttentionBridge />)
  return () => {
    const state = useAppStore.getState()
    const row = state.worktreesByRepo.repo?.find((w) => w.id === 'repo::/a')
    return row && selectWorkspaceLastActivityAt(state.worktreeActivityStamps, row)
  }
}

it("stamps a dispatched chat worker's workspace when it finishes, once per window", () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const readStamp = mountWorker('local')
  const sortEpoch = useAppStore.getState().sortEpoch

  act(() => complete('other-session', 1))
  expect(readStamp()).toBe(1)

  act(() => complete('worker-session', 1))
  expect(readStamp()).toBe(1_000_000)
  expect(useAppStore.getState().sortEpoch).toBe(sortEpoch + 1)

  vi.setSystemTime(1_005_000)
  act(() => complete('worker-session', 2))
  expect(readStamp()).toBe(1_000_000)
  expect(useAppStore.getState().sortEpoch).toBe(sortEpoch + 1)
})

it('leaves an environment-owned worker to its owning host', () => {
  vi.useFakeTimers({ now: 1_000_000 })
  const readStamp = mountWorker(toRuntimeExecutionHostId('env-1'))

  act(() => complete('worker-session', 1))
  expect(readStamp()).toBe(1)
})

it('a bot home chat turn end sets its completed state, entering clears and persists it, and the next completion sets it again', async () => {
  const HOME_ID = 'fw-ada'
  const HOME_KEY = folderWorkspaceKey(HOME_ID)
  const previousApi = window.api
  const persisted: (boolean | undefined)[] = []
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      ...previousApi,
      folderWorkspaces: {
        update: async ({
          folderWorkspaceId,
          updates
        }: {
          folderWorkspaceId: string
          updates: { isUnread?: boolean }
        }) => {
          persisted.push(updates.isUnread)
          const current = useAppStore
            .getState()
            .folderWorkspaces.find((workspace) => workspace.id === folderWorkspaceId)
          return current ? { ...current, ...updates } : null
        }
      }
    }
  })
  const bot = makeTestBot({
    id: 'ada',
    name: 'Ada',
    folderWorkspaceId: HOME_ID,
    chatSessionId: 'bot-home-chat'
  })
  const home = makeFolderWorkspace({ id: HOME_ID, executionHostId: 'local', isUnread: false })
  const homeTab = makeStructuredChatTab({
    id: structuredAgentSessionTabId('bot-home-chat'),
    entityId: 'bot-home-chat',
    worktreeId: HOME_KEY,
    executionHostId: 'local'
  })
  publishBots([bot])
  const previousUpdateFolder = useAppStore.getState().updateFolderWorkspace
  useAppStore.setState({
    activeWorktreeId: 'repo::/elsewhere',
    folderWorkspaces: [home],
    unifiedTabsByWorktree: { [HOME_KEY]: [homeTab] },
    updateFolderWorkspace: async (id, updates) => {
      persisted.push(updates.isUnread)
      useAppStore.setState((state) => ({
        folderWorkspaces: state.folderWorkspaces.map((workspace) =>
          workspace.id === id ? { ...workspace, ...updates } : workspace
        )
      }))
      return true
    }
  })
  const unread = (): boolean | undefined =>
    useAppStore.getState().folderWorkspaces.find((workspace) => workspace.id === HOME_ID)?.isUnread
  const emit = (completedAt: number): void => {
    for (const listener of listeners) {
      listener({
        type: 'completion',
        completion: {
          scope: {
            executionHostId: 'local',
            wslDistro: null,
            workspaceId: HOME_KEY,
            workspaceKind: 'folder'
          },
          sessionId: 'bot-home-chat',
          turnId: `turn-${completedAt}`,
          outcome: 'success',
          completedAt
        }
      })
    }
  }
  const view = render(<StructuredAgentSessionAttentionBridge />)
  try {
    await act(async () => {
      emit(1)
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(unread()).toBe(true))
    expect(persisted).toContain(true)

    // Clicking the bot reads its home: the mark clears and the read is persisted.
    await act(async () => {
      markBotHomeRead(HOME_ID, 'local')
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(unread()).toBe(false))
    expect(persisted.at(-1)).toBe(false)
    expect(persisted.filter((value) => value === false).length).toBeGreaterThanOrEqual(1)

    // The next completed turn lights the same bot again.
    await act(async () => {
      emit(2)
      await Promise.resolve()
    })
    await vi.waitFor(() => expect(unread()).toBe(true))
    expect(persisted.at(-1)).toBe(true)
  } finally {
    view.unmount()
    publishBots([])
    useAppStore.setState({
      folderWorkspaces: [],
      unifiedTabsByWorktree: {},
      updateFolderWorkspace: previousUpdateFolder
    })
    Object.defineProperty(window, 'api', { configurable: true, value: previousApi })
  }
})
