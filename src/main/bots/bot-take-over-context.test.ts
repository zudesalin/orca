import { describe, expect, it, vi } from 'vitest'
import { BOT_TAKE_OVER_METHOD } from '../runtime/rpc/methods/bots-take-over'
import * as botChatSession from './bot-chat-session'
import { makeTestBot } from './bot.test-fixture'

function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture supplies only the members exercised by the unit under test.
  return value as T
}

describe('bots.takeOver saved session context', () => {
  it('sends saved session context in the bot first message when the host takes it', async () => {
    const targetId = 'repo-demo::/work/wt-context'
    const sendToChat = vi.fn(
      async (_botId: string, _target: string, _text: string, _options?: unknown) => ({
        sessionId: 'sess-home-2',
        outcome: { kind: 'sent' },
        fingerprint: 'fp-context'
      })
    )
    const runtime = {
      bots: {
        assertEnabled: () => {},
        list: () => [makeTestBot({ id: 'bot-nova', name: 'Nova', folderWorkspaceId: 'home-nova' })],
        update: vi.fn(async () => {})
      },
      readStoreInstallationId: async () => 'inst-alpha',
      updateManagedWorktreeMeta: vi.fn(async () => ({})),
      getUIState: () => ({ workspaceStatuses: [] })
    }
    vi.spyOn(botChatSession, 'runtimeBotChats').mockReturnValue(
      stub({ sendToChat, sendToSession: vi.fn() })
    )

    await BOT_TAKE_OVER_METHOD.handler(
      {
        botId: 'bot-nova',
        chat: 'home',
        takeOver: {
          workspace: { id: targetId, name: 'Handed' },
          agents: [],
          context: 'Continue: fix the login redirect and rerun the tests.',
          goal: 'Ship it today.'
        }
      },
      stub({ runtime, callerScope: { kind: 'owner' } })
    )

    expect(sendToChat).toHaveBeenCalledTimes(1)
    const text = sendToChat.mock.calls[0]?.[2]
    expect(text).toContain(
      'Saved session context:\n\nContinue: fix the login redirect and rerun the tests.'
    )
    expect(text).toContain('Ship it today.')
    expect(text).not.toContain('Your owner gave no goal for it yet.')
  })
})
