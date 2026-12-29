import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ stopWorkerAndHelpers: vi.fn() }))

vi.mock('../runtime/rpc/methods/orchestration/worker/worker-stop', () => ({
  stopWorkerAndHelpers: mocks.stopWorkerAndHelpers
}))

import { BOT_TAKE_OVER_METHOD } from '../runtime/rpc/methods/bots/work/take-over'
import * as botChatSession from './chats/bot-chat-session'
import { makeTestBot } from './core/bot.test-fixture'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

afterEach(() => {
  vi.restoreAllMocks()
  mocks.stopWorkerAndHelpers.mockReset()
})

describe('bots.takeOver saved session context', () => {
  it.each(['home', 'new'] as const)(
    'sends saved session context to the bot Home chat when chat=%s, without starting a new session',
    async (chat) => {
      const targetId = 'repo-demo::/work/wt-context'
      const sendToChat = vi.fn(
        async (_botId: string, _target: string, _text: string, _options?: unknown) => ({
          sessionId: 'sess-home-2',
          outcome: { kind: 'sent' },
          fingerprint: 'fp-context'
        })
      )
      const sendToSession = vi.fn()
      const startBotSession = vi.spyOn(botChatSession, 'startBotSession')
      const runtime = {
        parts: {
          bots: {
            records: {
              assertEnabled: () => {},
              list: () => [
                makeTestBot({ id: 'bot-nova', name: 'Nova', folderWorkspaceId: 'home-nova' })
              ],
              update: vi.fn(async () => {})
            }
          },
          host: { readStoreInstallationId: async () => 'inst-alpha' },
          workspaces: { updateManagedWorktreeMeta: vi.fn(async () => ({})) }
        },
        getUIState: () => ({ workspaceStatuses: [] })
      }
      vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
        stub({ sendToChat, sendToSession })
      )

      await BOT_TAKE_OVER_METHOD.handler(
        {
          botId: 'bot-nova',
          chat,
          takeOver: {
            workspace: { id: targetId, name: 'Handed' },
            agents: [],
            context: 'Continue: fix the login redirect and rerun the tests.',
            goal: 'Ship it today.'
          }
        },
        stub({ runtime, callerScope: { kind: 'owner' } })
      )

      expect(startBotSession).not.toHaveBeenCalled()
      expect(sendToSession).not.toHaveBeenCalled()
      expect(sendToChat).toHaveBeenCalledTimes(1)
      expect(sendToChat.mock.calls[0]?.[3]).toEqual({
        kind: 'took-over',
        tookOver: { workspace: 'Handed', goal: 'Ship it today.', home: true }
      })
      const text = sendToChat.mock.calls[0]?.[2]
      expect(text).toContain(
        'Saved session context:\n\nContinue: fix the login redirect and rerun the tests.'
      )
      expect(text).toContain('Ship it today.')
      expect(text).not.toContain('Your owner gave no goal for it yet.')
    }
  )
})

describe('bots.takeOver main-chat hand-off', () => {
  it('delivers into the Home chat without stamping the workspace as handed over', async () => {
    const sendToChat = vi.fn(async (..._args: unknown[]) => ({
      sessionId: 'sess-main',
      outcome: { kind: 'sent' },
      fingerprint: 'fp-main'
    }))
    const runtime = {
      parts: {
        bots: {
          records: {
            assertEnabled: () => {},
            list: () => [
              makeTestBot({ id: 'bot-nova', name: 'Nova', folderWorkspaceId: 'home-nova' })
            ],
            update: vi.fn(async () => {})
          }
        },
        host: { readStoreInstallationId: async () => 'inst-alpha' },
        workspaces: { updateManagedWorktreeMeta: vi.fn(async () => ({})) }
      },
      getUIState: () => ({ workspaceStatuses: [] })
    }
    vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
      stub({ sendToChat, sendToSession: vi.fn() })
    )

    const result = await BOT_TAKE_OVER_METHOD.handler(
      {
        botId: 'bot-nova',
        chat: 'home',
        takeOver: {
          workspace: { id: 'folder:home-nova::/Users/me/notes', name: 'notes' },
          agents: [],
          context: 'Continue from the saved session.',
          handOffToMain: true
        }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )

    expect(result).toEqual({ sessionId: 'sess-main' })
    expect(sendToChat).toHaveBeenCalledTimes(1)
    const text = sendToChat.mock.calls[0]?.[2]
    expect(text).toContain('Saved session context:\n\nContinue from the saved session.')
    expect(text).toContain('Orca left it where it is')
    expect(runtime.parts.workspaces.updateManagedWorktreeMeta).not.toHaveBeenCalled()
    expect(runtime.parts.bots.records.update).not.toHaveBeenCalled()
  })
})

describe('bots.takeOver worker hand-off', () => {
  function workerRuntime(sendToChat: ReturnType<typeof vi.fn>) {
    const db = {
      workerDispatches: {
        getWorkerDispatch: vi.fn((id: string) =>
          id === 'dispatch-1'
            ? { dispatch_id: id, worktree_id: 'wt-1', state: 'working' }
            : undefined
        )
      },
      dispatches: {
        getDispatchContextById: vi.fn((id: string) =>
          id === 'dispatch-1'
            ? {
                id,
                task_id: 'task-1',
                progress_note: 'Redirect loop found',
                status: 'dispatched'
              }
            : undefined
        )
      },
      tasks: {
        getTask: vi.fn((id: string) =>
          id === 'task-1'
            ? {
                id,
                spec: 'Fix the login redirect.',
                result: 'Tests pass after the fix.'
              }
            : undefined
        )
      }
    }
    const runtime = {
      parts: {
        bots: {
          records: {
            assertEnabled: () => {},
            list: () => [
              makeTestBot({ id: 'bot-nova', name: 'Nova', folderWorkspaceId: 'home-nova' })
            ],
            update: vi.fn(async () => {})
          }
        },
        host: { readStoreInstallationId: async () => 'inst-alpha' },
        workspaces: { updateManagedWorktreeMeta: vi.fn(async () => ({})) },
        orchestration: { getOrchestrationDb: () => db }
      },
      getUIState: () => ({ workspaceStatuses: [] })
    }
    vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
      stub({ sendToChat, sendToSession: vi.fn() })
    )
    return runtime
  }

  it('delivers the worker into the target bot main chat and stops it once accepted', async () => {
    const sendToChat = vi.fn(async (..._args: unknown[]) => ({
      sessionId: 'sess-main',
      outcome: { kind: 'sent' },
      fingerprint: 'fp-worker'
    }))
    const runtime = workerRuntime(sendToChat)
    mocks.stopWorkerAndHelpers.mockResolvedValue({ state: 'stopped' })

    const result = await BOT_TAKE_OVER_METHOD.handler(
      {
        botId: 'bot-nova',
        chat: 'home',
        takeOver: {
          workspace: { id: 'wt-1', name: 'login-fix' },
          agents: [],
          worker: {
            dispatchId: 'dispatch-1',
            title: 'Fix login redirect',
            branch: 'fix/login',
            agent: 'claude'
          }
        }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )

    expect(result).toEqual({ sessionId: 'sess-main' })
    expect(sendToChat).toHaveBeenCalledTimes(1)
    expect(sendToChat.mock.calls[0]?.[0]).toBe('bot-nova')
    expect(sendToChat.mock.calls[0]?.[1]).toBe('owner')
    const text = sendToChat.mock.calls[0]?.[2]
    expect(text).toContain('Its worker "Fix login redirect" (claude, state: working)')
    expect(text).toContain('Its branch is fix/login.')
    expect(text).toContain('Its latest progress note: Redirect loop found')
    expect(text).toContain('What it was asked to do:\n\nFix the login redirect.')
    expect(text).toContain('What it last reported:\n\nTests pass after the fix.')
    expect(sendToChat.mock.calls[0]?.[3]).toEqual({
      kind: 'took-over',
      tookOver: { workspace: 'login-fix', home: true }
    })
    expect(mocks.stopWorkerAndHelpers).toHaveBeenCalledWith(runtime, 'dispatch-1', undefined)
    expect(sendToChat.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.stopWorkerAndHelpers.mock.invocationCallOrder[0]
    )
  })

  it('refuses a missing worker with a clear error and leaves the target and workspace alone', async () => {
    const sendToChat = vi.fn()
    const runtime = workerRuntime(sendToChat)

    await expect(
      BOT_TAKE_OVER_METHOD.handler(
        {
          botId: 'bot-nova',
          chat: 'home',
          takeOver: {
            workspace: { id: 'wt-1', name: 'login-fix' },
            agents: [],
            worker: { dispatchId: 'dispatch-gone', title: 'Old worker' }
          }
        },
        stub({ runtime, callerScope: { kind: 'owner' } })
      )
    ).rejects.toThrow(
      /Worker Old worker.*no longer on this computer|Old worker.*no longer on this computer/i
    )

    expect(sendToChat).not.toHaveBeenCalled()
    expect(runtime.parts.workspaces.updateManagedWorktreeMeta).not.toHaveBeenCalled()
    expect(runtime.parts.bots.records.update).not.toHaveBeenCalled()
    expect(mocks.stopWorkerAndHelpers).not.toHaveBeenCalled()
  })

  it('refuses a worker that belongs to another workspace', async () => {
    const sendToChat = vi.fn()
    const runtime = workerRuntime(sendToChat)

    await expect(
      BOT_TAKE_OVER_METHOD.handler(
        {
          botId: 'bot-nova',
          chat: 'home',
          takeOver: {
            workspace: { id: 'wt-other', name: 'other' },
            agents: [],
            worker: { dispatchId: 'dispatch-1', title: 'Fix login redirect' }
          }
        },
        stub({ runtime, callerScope: { kind: 'owner' } })
      )
    ).rejects.toThrow(/belongs to another workspace/)

    expect(sendToChat).not.toHaveBeenCalled()
    expect(mocks.stopWorkerAndHelpers).not.toHaveBeenCalled()
  })
})
