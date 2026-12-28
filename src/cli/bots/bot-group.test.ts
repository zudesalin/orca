import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  type BotGroupRoomHistory
} from '../../shared/bots/groups/bot-group'
import { BOT_GROUP_HANDLERS, formatBotGroupHistory } from './bot-group'

const START = 1_700_000_000_000

const history = (
  fields: Partial<Omit<BotGroupRoomHistory, 'truncated'>> & { truncated?: boolean } = {}
): BotGroupRoomHistory => {
  const { truncated = true, ...rest } = fields
  return {
    groupId: 'group-ops',
    groupName: 'Ops',
    roomName: 'Ops',
    entries: [
      {
        author: { kind: 'owner' },
        sender: 'Owner',
        time: new Date(START).toISOString(),
        sequence: 1,
        messageId: 'm1',
        text: 'Ship Friday'
      },
      {
        author: { kind: 'bot', id: 'bot-scout', name: 'Scout' },
        sender: 'Scout',
        time: new Date(START + 1_000).toISOString(),
        sequence: 2,
        messageId: 'm2',
        text: 'On it',
        images: [{ name: 'plan.png', path: '/tmp/plan.png' }],
        truncated: true
      }
    ],
    hasEarlier: true,
    nextBeforeSequence: 2,
    ...rest,
    ...(truncated ? { truncated: true as const } : {})
  }
}

const originalEnv = {
  session: process.env.ORCA_AGENT_SESSION_ID,
  token: process.env.ORCA_BOT_TOOLS_TOKEN
}

afterEach(() => {
  if (originalEnv.session === undefined) {
    delete process.env.ORCA_AGENT_SESSION_ID
  } else {
    process.env.ORCA_AGENT_SESSION_ID = originalEnv.session
  }
  if (originalEnv.token === undefined) {
    delete process.env.ORCA_BOT_TOOLS_TOKEN
  } else {
    process.env.ORCA_BOT_TOOLS_TOKEN = originalEnv.token
  }
  vi.restoreAllMocks()
})

function run(flags: Record<string, string | boolean>, result = history()) {
  process.env.ORCA_AGENT_SESSION_ID = 'bot-group-member-scout'
  process.env.ORCA_BOT_TOOLS_TOKEN = 'bot-tool-token'
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const call = vi.fn(async () => ({ ok: true, id: '1', result, _meta: { runtimeId: 'host' } }))
  return {
    log,
    call,
    run: () =>
      BOT_GROUP_HANDLERS['bot group read']!({
        flags: new Map(Object.entries(flags)),
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls `call`.
        client: { call } as never,
        cwd: process.cwd(),
        json: false
      })
  }
}

describe('formatBotGroupHistory', () => {
  it('prints the room, each message with sequence, time and sender, and paging hints', () => {
    expect(formatBotGroupHistory(history())).toBe(
      [
        'Group "Ops"',
        `#1 ${new Date(START).toISOString()} Owner: Ship Friday`,
        `#2 ${new Date(START + 1_000).toISOString()} Scout: On it [1 image(s)] (truncated)`,
        'Older messages are available; repeat with --before 2.',
        'Some message text was shortened.'
      ].join('\n')
    )
  })

  it('names a thread room and prints a placeholder when the room is empty', () => {
    expect(
      formatBotGroupHistory(
        history({
          threadId: 'thread-deploy',
          roomName: 'Deploy',
          entries: [],
          hasEarlier: false,
          truncated: false
        })
      )
    ).toBe('Group "Ops", room "Deploy"\nNo messages.')
  })
})

describe('bot group read', () => {
  it('sends the chat, token and paging flags and prints the room', async () => {
    const {
      call,
      run: execute,
      log
    } = run({
      group: 'group-ops',
      thread: 'thread-deploy',
      limit: '10',
      before: '20'
    })
    await execute()
    expect(call).toHaveBeenCalledWith('bots.groups.history', {
      callerSessionId: 'bot-group-member-scout',
      botToken: 'bot-tool-token',
      groupId: 'group-ops',
      threadId: 'thread-deploy',
      limit: 10,
      beforeSequence: 20
    })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Group "Ops"'))
  })

  it('omits absent flags and works in JSON mode', async () => {
    const { call, run: execute, log } = run({}, history({ hasEarlier: false, truncated: false }))
    await execute()
    expect(call).toHaveBeenCalledWith('bots.groups.history', {
      callerSessionId: 'bot-group-member-scout',
      botToken: 'bot-tool-token'
    })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Group "Ops"'))
  })

  it('refuses a non-chat caller, --thread without --group, and an oversized limit', async () => {
    const missing = run({})
    delete process.env.ORCA_AGENT_SESSION_ID
    await expect(missing.run()).rejects.toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)

    await expect(run({ thread: 'thread-deploy' }).run()).rejects.toThrow('--thread needs --group')
    await expect(run({ limit: '51' }).run()).rejects.toThrow('--limit may be at most 50')
  })
})
