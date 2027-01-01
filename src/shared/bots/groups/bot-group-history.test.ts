import { describe, expect, it } from 'vitest'
import {
  BOT_GROUP_CONTEXT_MAX,
  BOT_GROUP_HISTORY_ENTRY_MAX_CHARS,
  botGroupContext,
  botGroupMessageLines,
  buildBotGroupHistory,
  fitBotGroupContext,
  orderBotGroupMessages,
  type BotGroupRoomLine
} from './bot-group-history'
import type { BotGroupMessage, BotGroupTurn } from './bot-group-schema'

const START = 1_700_000_000_000
const at = (sequence: number) => START + sequence * 1_000

function post(
  fields: Partial<BotGroupMessage> & Pick<BotGroupMessage, 'id' | 'sequence'>
): BotGroupMessage {
  return {
    groupId: 'group-1',
    author: { kind: 'owner' },
    text: `message ${fields.sequence}`,
    createdAt: at(fields.sequence),
    turns: [],
    ...fields
  }
}

function turn(fields: Partial<BotGroupTurn> & Pick<BotGroupTurn, 'operationId'>): BotGroupTurn {
  return {
    botId: 'bot-a',
    botName: 'Scout',
    avatar: null,
    agent: 'claude',
    sessionId: 'session-a',
    ...fields
  }
}

describe('orderBotGroupMessages', () => {
  it('drops commands, keeps the newest copy of a repeated id, and sorts by sequence, time and id', () => {
    const ordered = orderBotGroupMessages([
      post({ id: 'm3', sequence: 3 }),
      post({ id: 'm1', sequence: 1 }),
      post({
        id: 'm-command',
        sequence: 2,
        command: { name: 'compact', instructions: '/compact' }
      }),
      post({ id: 'm2', sequence: 2, text: 'older copy', createdAt: at(2) }),
      post({ id: 'm2', sequence: 2, text: 'newer copy', createdAt: at(2) + 5 }),
      post({ id: 'm-tie-b', sequence: 4, createdAt: at(4) }),
      post({ id: 'm-tie-a', sequence: 4, createdAt: at(4) })
    ])
    expect(ordered.map(({ id, text }) => [id, text])).toEqual([
      ['m1', 'message 1'],
      ['m2', 'newer copy'],
      ['m3', 'message 3'],
      ['m-tie-a', 'message 4'],
      ['m-tie-b', 'message 4']
    ])
  })
})

describe('botGroupContext', () => {
  it('attributes each room line with sender, time, sequence and post id, and leaves out own replies', () => {
    const first = post({
      id: 'm1',
      sequence: 1,
      text: 'Ship it',
      images: [{ path: '/tmp/plan.png', name: 'plan.png', bytes: 10 }],
      turns: [
        turn({
          operationId: 'op-forge',
          botId: 'bot-b',
          botName: 'Forge',
          sessionId: 'session-b',
          reply: 'Forge words'
        }),
        turn({
          operationId: 'op-quiet',
          botId: 'bot-b',
          botName: 'Forge',
          sessionId: 'session-b',
          reply: 'NO_REPLY'
        })
      ]
    })
    const second = post({ id: 'm2', sequence: 2, text: 'Check logs' })
    const completed = new Map([
      ['op-forge', 'Forge words'],
      ['op-quiet', 'NO_REPLY']
    ])
    const lines = JSON.parse(
      botGroupContext([first, second], completed, { botId: 'bot-a', sessionId: 'session-a' })
    ) as BotGroupRoomLine[]
    expect(lines).toEqual([
      {
        author: { kind: 'owner' },
        sender: 'Owner',
        time: new Date(at(1)).toISOString(),
        sequence: 1,
        messageId: 'm1',
        text: 'Ship it',
        images: [{ name: 'plan.png', path: '/tmp/plan.png' }]
      },
      {
        author: { kind: 'bot', id: 'bot-b', name: 'Forge' },
        sender: 'Forge',
        time: new Date(at(1)).toISOString(),
        sequence: 1,
        messageId: 'm1',
        text: 'Forge words'
      },
      {
        author: { kind: 'owner' },
        sender: 'Owner',
        time: new Date(at(2)).toISOString(),
        sequence: 2,
        messageId: 'm2',
        text: 'Check logs'
      }
    ])
  })

  it('drops everything before the last turn that counted, not only that post', () => {
    const first = post({ id: 'm1', sequence: 1, text: 'Old post' })
    const seenPost = post({
      id: 'm2',
      sequence: 2,
      text: 'Already answered',
      turns: [turn({ operationId: 'op-seen', reply: 'Own reply' })]
    })
    const last = post({ id: 'm3', sequence: 3, text: 'New post' })
    const lines = JSON.parse(
      botGroupContext([first, seenPost, last], new Map([['op-seen', 'Own reply']]), {
        botId: 'bot-a',
        sessionId: 'session-a'
      })
    ) as BotGroupRoomLine[]
    expect(lines.map(({ messageId, text }) => [messageId, text])).toEqual([['m3', 'New post']])
  })

  it('starts after the last turn that counted, skipping only that post and keeping other replies', () => {
    const first = post({
      id: 'm1',
      sequence: 1,
      text: 'Old post',
      turns: [
        turn({ operationId: 'op-own', reply: 'Own reply' }),
        turn({
          operationId: 'op-forge',
          botId: 'bot-b',
          botName: 'Forge',
          sessionId: 'session-b',
          reply: 'Forge reply'
        })
      ]
    })
    const second = post({ id: 'm2', sequence: 2, text: 'Next post' })
    const completed = new Map([
      ['op-own', 'Own reply'],
      ['op-forge', 'Forge reply']
    ])
    const lines = JSON.parse(
      botGroupContext([first, second], completed, { botId: 'bot-a', sessionId: 'session-a' })
    ) as BotGroupRoomLine[]
    expect(lines.map(({ text, sequence }) => [sequence, text])).toEqual([
      [1, 'Forge reply'],
      [2, 'Next post']
    ])
  })

  it('does not count a mail, failed or never-reached turn as having seen the room', () => {
    const mail = post({
      id: 'm1',
      sequence: 1,
      text: 'First post',
      turns: [turn({ operationId: 'op-mail', mailbox: true, reply: 'Mailed reply' })]
    })
    const failed = post({
      id: 'm2',
      sequence: 2,
      text: 'Second post',
      turns: [turn({ operationId: 'op-failed', error: 'failed', reply: 'Failed reply' })]
    })
    const reached = post({
      id: 'm3',
      sequence: 3,
      text: 'Third post',
      turns: [turn({ operationId: 'op-never', reply: 'Never reached' })]
    })
    const last = post({ id: 'm4', sequence: 4, text: 'Fourth post' })
    const lines = JSON.parse(
      botGroupContext(
        [mail, failed, reached, last],
        new Map(),
        { botId: 'bot-a', sessionId: 'session-a' },
        new Set(['op-never'])
      )
    ) as BotGroupRoomLine[]
    expect(lines.map(({ text }) => text)).toEqual([
      'First post',
      'Second post',
      'Third post',
      'Fourth post'
    ])
  })

  it('caps the quoted history and keeps the newest lines within the budget', () => {
    const posts = Array.from({ length: 30 }, (_, index) =>
      post({
        id: `m${index + 1}`,
        sequence: index + 1,
        text: `${index + 1}: ${'x'.repeat(900)}`
      })
    )
    const context = botGroupContext(posts, new Map(), { botId: 'bot-a', sessionId: 'session-a' })
    expect(context.length).toBeLessThanOrEqual(BOT_GROUP_CONTEXT_MAX)
    const lines = JSON.parse(context) as BotGroupRoomLine[]
    expect(lines.at(-1)?.sequence).toBe(30)
    expect(lines.map(({ sequence }) => sequence)).toEqual(
      lines.map(({ sequence }) => sequence).toSorted((left, right) => left - right)
    )
    expect(lines.length).toBeLessThan(30)
  })
})

describe('botGroupMessageLines', () => {
  it('uses persisted replies, strips the quiet marker, and appends a distinct answer', () => {
    const message = post({
      id: 'm1',
      sequence: 1,
      turns: [
        turn({ operationId: 'op-a', reply: 'NO_REPLY\nActual update' }),
        turn({ operationId: 'op-b', reply: 'NO_REPLY' }),
        turn({ operationId: 'op-c', reply: 'Done', answer: '42' })
      ]
    })
    expect(botGroupMessageLines(message).map(({ sender, text }) => [sender, text])).toEqual([
      ['Owner', 'message 1'],
      ['Scout', 'Actual update'],
      ['Scout', 'Done\n\n42']
    ])
  })

  it('emits an operation once and shows attached images when a post has no text', () => {
    const message = post({
      id: 'm1',
      sequence: 1,
      text: '',
      images: [{ path: '/tmp/shot.png', name: 'shot.png', bytes: 10 }],
      turns: [
        turn({ operationId: 'op-same', reply: 'Once' }),
        turn({ operationId: 'op-same', reply: 'Again' })
      ]
    })
    const lines = botGroupMessageLines(message, { seenOperations: new Set() })
    expect(lines.map(({ text, images }) => [text, images?.length ?? 0])).toEqual([
      ['(Attached images only.)', 1],
      ['Once', 0]
    ])
  })
})

describe('fitBotGroupContext', () => {
  it('leaves a fitting array untouched', () => {
    expect(fitBotGroupContext([{ text: 'hi' }])).toBe('[{"text":"hi"}]')
  })

  it('drops the oldest lines to stay under the budget', () => {
    const lines = Array.from({ length: 20 }, (_, index) => ({
      sender: 'Owner',
      sequence: index + 1,
      text: `${index + 1}: ${'x'.repeat(1_500)}`
    }))
    const encoded = fitBotGroupContext(lines)
    expect(encoded.length).toBeLessThanOrEqual(BOT_GROUP_CONTEXT_MAX)
    const kept = JSON.parse(encoded) as typeof lines
    expect(kept.at(-1)?.sequence).toBe(20)
    expect(kept.length).toBeLessThan(20)
    expect(kept[0]?.sequence).toBeGreaterThan(1)
  })

  it('shortens a newest line that alone exceeds the budget around its middle', () => {
    const newest = {
      author: { kind: 'owner' as const },
      sender: 'Owner',
      time: new Date(at(2)).toISOString(),
      sequence: 2,
      messageId: 'm2',
      text: 'y'.repeat(30_000)
    }
    const encoded = fitBotGroupContext([{ text: 'older' }, newest])
    expect(encoded.length).toBeLessThanOrEqual(BOT_GROUP_CONTEXT_MAX)
    const kept = JSON.parse(encoded) as (typeof newest)[]
    expect(kept).toHaveLength(1)
    expect(kept[0]).toMatchObject({ sequence: 2, messageId: 'm2' })
    expect(kept[0]?.text.length).toBeLessThan(30_000)
    expect(kept[0]?.text).toContain('…')
    expect(kept[0]?.text.startsWith('yyy')).toBe(true)
    expect(kept[0]?.text.endsWith('yyy')).toBe(true)
  })

  it('keeps the required tail lines when they share the budget', () => {
    const lines = [1, 2, 3].map((sequence) => ({
      sequence,
      text: `line ${sequence} ${'z'.repeat(15_000)}`
    }))
    const kept = JSON.parse(fitBotGroupContext(lines, 2)) as typeof lines
    expect(kept.map(({ sequence }) => sequence)).toEqual([2, 3])
    expect(kept[0]?.text).toBe(lines[1]?.text)
    expect(kept[1]?.text).toBe(lines[2]?.text)
  })
})

describe('buildBotGroupHistory', () => {
  it('returns room lines oldest first, deduplicated by operation, excluding commands and quiet turns', () => {
    const first = post({
      id: 'm1',
      sequence: 1,
      turns: [turn({ operationId: 'op-shared', reply: 'Shared reply' })]
    })
    const second = post({
      id: 'm2',
      sequence: 2,
      text: 'Next',
      turns: [
        turn({ operationId: 'op-shared', reply: 'Repeated operation' }),
        turn({ operationId: 'op-quiet', reply: 'NO_REPLY' }),
        turn({ operationId: 'op-later', reply: 'Lands later' })
      ]
    })
    const command = post({
      id: 'm3',
      sequence: 3,
      text: '',
      command: { name: 'compact', instructions: '/compact' }
    })
    const history = buildBotGroupHistory([command, second, first])
    expect(
      history.entries.map(({ messageId, sender, sequence, text }) => ({
        messageId,
        sender,
        sequence,
        text
      }))
    ).toEqual([
      { messageId: 'm1', sender: 'Owner', sequence: 1, text: 'message 1' },
      { messageId: 'm1', sender: 'Scout', sequence: 1, text: 'Shared reply' },
      { messageId: 'm2', sender: 'Owner', sequence: 2, text: 'Next' },
      { messageId: 'm2', sender: 'Scout', sequence: 2, text: 'Lands later' }
    ])
    expect(history.truncated).toBe(false)
    expect(history.omitted).toBe(false)
  })

  it('caps each message at the entry limit and reports truncation', () => {
    const history = buildBotGroupHistory([
      post({ id: 'm1', sequence: 1, text: 'q'.repeat(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS + 500) })
    ])
    expect(history.entries).toHaveLength(1)
    expect(history.entries[0]?.text.length).toBe(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS)
    expect(history.entries[0]).toMatchObject({ truncated: true })
    expect(history.entries[0]?.text.endsWith('…')).toBe(true)
    expect(history.truncated).toBe(true)
    expect(history.omitted).toBe(false)
  })

  it('drops older messages whole when the character budget is spent', () => {
    const history = buildBotGroupHistory(
      [
        post({ id: 'm1', sequence: 1, text: 'a'.repeat(200) }),
        post({ id: 'm2', sequence: 2, text: 'b'.repeat(200) }),
        post({ id: 'm3', sequence: 3, text: 'c'.repeat(200) })
      ],
      600
    )
    expect(history.entries.map(({ messageId }) => messageId)).toEqual(['m3'])
    expect(history.omitted).toBe(true)
    expect(history.truncated).toBe(false)
  })

  it('keeps a shortened newest line within the budget and marks omitted only when lines were left out', () => {
    const single = buildBotGroupHistory(
      [post({ id: 'm1', sequence: 1, text: 'n'.repeat(2_000) })],
      500
    )
    expect(single.entries).toHaveLength(1)
    expect(single.entries[0]?.text.endsWith('…')).toBe(true)
    expect(single.entries[0]).toMatchObject({ truncated: true })
    expect(single.truncated).toBe(true)
    expect(single.omitted).toBe(false)
    expect(JSON.stringify(single.entries).length).toBeLessThanOrEqual(500)

    const withOlder = buildBotGroupHistory(
      [
        post({ id: 'm1', sequence: 1, text: 'older' }),
        post({ id: 'm2', sequence: 2, text: 'n'.repeat(2_000) })
      ],
      500
    )
    expect(withOlder.entries.map(({ messageId }) => messageId)).toEqual(['m2'])
    expect(withOlder.truncated).toBe(true)
    expect(withOlder.omitted).toBe(true)
  })
})
