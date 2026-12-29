import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_GROUP_HISTORY_ENTRY_MAX_CHARS,
  BOT_GROUP_HISTORY_MAX_CHARS,
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  BotGroupMemberRead,
  type BotGroup,
  type BotGroupMessage,
  type BotGroupRoomHistory,
  type BotGroupRoomLine,
  type BotGroupTurn
} from '../../../shared/bots/groups/bot-group'
import { botGroupPostReach } from '../../../shared/bots/groups/bot-group-post-reach'
import type { Bot } from '../../../shared/bot-types'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { readBotGroupMemberHistory } from './bot-group-member-history'
import { runtimeBotGroups, type BotGroupRuntime } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'

const START = 1_700_000_000_000
const SCOUT_SESSION = 'bot-group-member-scout-room'
const FORGE_SESSION = 'bot-group-member-forge-room'
const SCOUT_THREAD = 'bot-group-member-scout-thread'
const FORGE_THREAD = 'bot-group-member-forge-thread'
const SCOUT_OLD = 'bot-group-member-scout-old'
const GHOST_SESSION = 'bot-group-member-ghost-secret'
const SCOUT_SIDE = 'bot-group-member-scout-side'
const OWNER_SESSION = 'owner-chat'

let directory: string
let db: OrchestrationDb
let notify: ReturnType<typeof vi.fn>
let groups: BotGroupRuntime
let bots: Bot[]

const makeBot = (id: string, name: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the room flow reads only the bot's id, name, look and agent.
  ({ id, name, avatar: null, agent: 'claude' }) as unknown as Bot
const scout = makeBot('bot-scout', 'Scout')
const forge = makeBot('bot-forge', 'Forge')
const ghost = makeBot('bot-ghost', 'Ghost')

const opsGroup = (): BotGroup => ({
  id: 'group-ops',
  name: 'Ops',
  hostId: 'local',
  revision: 1,
  folder: '/work/ops',
  folderWorkspaceId: 'folder:ops',
  createdAt: 0,
  members: [
    { botId: scout.id, sessionId: SCOUT_SESSION },
    { botId: forge.id, sessionId: FORGE_SESSION }
  ],
  formerSessionIds: [SCOUT_OLD],
  threads: [
    {
      id: 'thread-deploy',
      createdAt: 1,
      title: 'Deploy',
      members: [
        { botId: scout.id, sessionId: SCOUT_THREAD },
        { botId: forge.id, sessionId: FORGE_THREAD }
      ]
    },
    {
      id: 'thread-forge-only',
      createdAt: 2,
      members: [{ botId: forge.id, sessionId: FORGE_THREAD }]
    }
  ],
  replyMode: { kind: 'mentions' }
})

const secretGroup = (): BotGroup => ({
  id: 'group-secret',
  name: 'Secret',
  hostId: 'local',
  revision: 1,
  folder: '/work/secret',
  folderWorkspaceId: 'folder:secret',
  createdAt: 0,
  members: [{ botId: ghost.id, sessionId: GHOST_SESSION }],
  replyMode: { kind: 'mentions' }
})

const sideGroup = (): BotGroup => ({
  id: 'group-side',
  name: 'Side',
  hostId: 'local',
  revision: 1,
  folder: '/work/side',
  folderWorkspaceId: 'folder:side',
  createdAt: 0,
  members: [{ botId: scout.id, sessionId: SCOUT_SIDE }],
  replyMode: { kind: 'mentions' }
})

function seed(): void {
  groups.store.put(opsGroup())
  groups.store.put(secretGroup())
  groups.store.put(sideGroup())
}

function turn(
  fields: Partial<BotGroupTurn> &
    Pick<BotGroupTurn, 'operationId' | 'botId' | 'botName' | 'sessionId'>
): BotGroupTurn {
  return { avatar: null, agent: 'claude', reply: null, ...fields }
}

function append(
  fields: Partial<BotGroupMessage> &
    Pick<BotGroupMessage, 'id' | 'groupId' | 'text'> & {
      at?: number
      turns?: BotGroupTurn[]
    },
  contexts?: Map<string, string>
): BotGroupMessage {
  const { at, turns, ...rest } = fields
  return groups.store.append(
    {
      author: { kind: 'owner' },
      createdAt: at ?? START,
      ...rest,
      turns: turns ?? []
    },
    contexts
  )
}

function read(
  params: Partial<Parameters<typeof readBotGroupMemberHistory>[1]>,
  tokenBotId = scout.id
) {
  return readBotGroupMemberHistory(
    groups,
    { callerSessionId: SCOUT_SESSION, ...params },
    { tokenBotId }
  )
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-member-history-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  notify = vi.fn()
  bots = [scout, forge, ghost]
  const runtime = {
    parts: {
      orchestration: { getOrchestrationDb: () => db },
      bots: { records: { assertEnabled: () => {}, enabled: () => true, list: () => bots } }
    },
    notifyBotGroupsChanged: notify
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: history reads only the store and bot names.
  groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  notify.mockClear()
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('bot group member history', () => {
  it('reads its own room oldest first with sender, time, sequence and post id', () => {
    seed()
    const first = append({
      id: 'm1',
      groupId: 'group-ops',
      text: 'Morning team',
      at: START + 1_000
    })
    const second = append({
      id: 'm2',
      groupId: 'group-ops',
      author: { kind: 'bot', id: scout.id, name: 'Scout' },
      text: '@Forge run the tests',
      at: START + 2_000,
      turns: [
        turn({
          operationId: 'op-forge',
          botId: forge.id,
          botName: 'Forge',
          sessionId: FORGE_SESSION,
          reply: 'Tests pass on main'
        })
      ]
    })
    const third = append({
      id: 'm3',
      groupId: 'group-ops',
      text: '',
      at: START + 3_000,
      images: [{ path: '/tmp/shot.png', name: 'shot.png', bytes: 10 }]
    })

    const history = read({})
    expect(history).toMatchObject({
      groupId: 'group-ops',
      groupName: 'Ops',
      roomName: 'Ops',
      hasEarlier: false
    })
    expect(history.threadId).toBeUndefined()
    expect(history.nextBeforeSequence).toBeUndefined()
    expect(history.truncated).toBeUndefined()
    expect(history.entries).toEqual([
      {
        author: { kind: 'owner' },
        sender: 'Owner',
        time: new Date(START + 1_000).toISOString(),
        sequence: first.sequence,
        messageId: 'm1',
        text: 'Morning team'
      },
      {
        author: { kind: 'bot', id: scout.id, name: 'Scout' },
        sender: 'Scout',
        time: new Date(START + 2_000).toISOString(),
        sequence: second.sequence,
        messageId: 'm2',
        text: '@Forge run the tests'
      },
      {
        author: { kind: 'bot', id: forge.id, name: 'Forge' },
        sender: 'Forge',
        time: new Date(START + 2_000).toISOString(),
        sequence: second.sequence,
        messageId: 'm2',
        text: 'Tests pass on main'
      },
      {
        author: { kind: 'owner' },
        sender: 'Owner',
        time: new Date(START + 3_000).toISOString(),
        messageId: 'm3',
        sequence: third.sequence,
        text: '(Attached images only.)',
        images: [{ name: 'shot.png', path: '/tmp/shot.png' }]
      }
    ])
  })

  it('keeps a thread room separate from the original room and names it by its title', () => {
    seed()
    append({ id: 'original', groupId: 'group-ops', text: 'Original room' })
    append({
      id: 'in-thread',
      groupId: 'group-ops',
      threadId: 'thread-deploy',
      text: 'Deploy step one'
    })
    append({
      id: 'untitled',
      groupId: 'group-ops',
      threadId: 'thread-forge-only',
      text: 'Forge only'
    })

    const original = read({})
    expect(original.entries.map(({ text }) => text)).toEqual(['Original room'])
    expect(original.roomName).toBe('Ops')

    const thread = read({ callerSessionId: SCOUT_THREAD })
    expect(thread).toMatchObject({
      groupId: 'group-ops',
      groupName: 'Ops',
      threadId: 'thread-deploy',
      roomName: 'Deploy',
      hasEarlier: false
    })
    expect(thread.entries.map(({ text }) => text)).toEqual(['Deploy step one'])

    const untitled = read(
      { callerSessionId: FORGE_SESSION, groupId: 'group-ops', threadId: 'thread-forge-only' },
      forge.id
    )
    expect(untitled.roomName).toBe('Ops')
    expect(untitled.entries.map(({ text }) => text)).toEqual(['Forge only'])
  })

  it('caps each message and reports truncation without inventing an earlier page', () => {
    seed()
    const long = append({
      id: 'long',
      groupId: 'group-ops',
      text: 'x'.repeat(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS + 500)
    })
    const history = read({})
    expect(history.entries).toHaveLength(1)
    expect(history.entries[0]).toMatchObject({
      sequence: long.sequence,
      messageId: 'long',
      truncated: true
    })
    expect(history.entries[0]?.text.length).toBe(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS)
    expect(history.entries[0]?.text.endsWith('…')).toBe(true)
    expect(history.truncated).toBe(true)
    expect(history.hasEarlier).toBe(false)
    expect(history.nextBeforeSequence).toBeUndefined()

    append({ id: 'older', groupId: 'group-side', text: 'older' })
    append({
      id: 'side-long',
      groupId: 'group-side',
      text: 'y'.repeat(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS + 500),
      at: START + 1_000
    })
    const withOlder = read({ groupId: 'group-side' })
    expect(withOlder.entries.map(({ messageId }) => messageId)).toEqual(['older', 'side-long'])
    expect(withOlder.entries[1]?.text.length).toBe(BOT_GROUP_HISTORY_ENTRY_MAX_CHARS)
    expect(withOlder.entries[1]?.truncated).toBe(true)
    expect(withOlder.truncated).toBe(true)
    expect(withOlder.hasEarlier).toBe(false)
    expect(withOlder.nextBeforeSequence).toBeUndefined()

    const stored = Array.from({ length: 10 }, (_, index) =>
      append({
        id: `long-${index + 1}`,
        groupId: 'group-ops',
        threadId: 'thread-deploy',
        text: `${index + 1}: ${'w'.repeat(7_000)}`,
        at: START + 2_000 + index
      })
    )
    const many = read({ callerSessionId: SCOUT_THREAD })
    expect(JSON.stringify(many.entries).length).toBeLessThanOrEqual(BOT_GROUP_HISTORY_MAX_CHARS)
    expect(many.entries.length).toBeLessThan(10)
    expect(many.entries.at(-1)?.messageId).toBe('long-10')
    expect(many.entries[0]?.sequence).toBeGreaterThan(stored[0]!.sequence)
    expect(many.hasEarlier).toBe(true)
    expect(many.nextBeforeSequence).toBe(many.entries[0]?.sequence)
  })

  it('defaults to 20 messages, accepts up to 50, and refuses out-of-range limits', () => {
    seed()
    const stored = Array.from({ length: 25 }, (_, index) =>
      append({
        id: `p${index + 1}`,
        groupId: 'group-ops',
        text: `post ${index + 1}`,
        at: START + index
      })
    )
    const history = read({})
    expect(history.entries.map(({ messageId }) => messageId)).toEqual(
      stored.slice(5).map(({ id }) => id)
    )
    expect(history.entries[0]?.sequence).toBe(stored[5]?.sequence)
    expect(history.hasEarlier).toBe(true)
    expect(history.nextBeforeSequence).toBe(history.entries[0]?.sequence)

    expect(read({ limit: 50 }).entries).toHaveLength(25)
    expect(read({ limit: 25 }).hasEarlier).toBe(false)
    expect(() => read({ limit: 51 })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ limit: 0 })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(
      BotGroupMemberRead.safeParse({ callerSessionId: SCOUT_SESSION, limit: 50 }).success
    ).toBe(true)
    expect(
      BotGroupMemberRead.safeParse({ callerSessionId: SCOUT_SESSION, limit: 51 }).success
    ).toBe(false)
    expect(
      BotGroupMemberRead.safeParse({ callerSessionId: SCOUT_SESSION, beforeSequence: 0 }).success
    ).toBe(false)
  })

  it('pages older messages with --before and no gap or duplicate', () => {
    seed()
    const stored = Array.from({ length: 12 }, (_, index) =>
      append({
        id: `p${index + 1}`,
        groupId: 'group-ops',
        text: `post ${index + 1}`,
        at: START + index
      })
    )
    const pages: BotGroupRoomHistory[] = []
    let beforeSequence: number | undefined
    do {
      const page = read({
        limit: 5,
        ...(beforeSequence !== undefined ? { beforeSequence } : {})
      })
      pages.unshift(page)
      beforeSequence = page.nextBeforeSequence
      if (!page.hasEarlier) {
        expect(page.nextBeforeSequence).toBeUndefined()
      }
    } while (beforeSequence !== undefined)
    expect(pages.map((page) => page.entries.map(({ messageId }) => messageId))).toEqual([
      ['p1', 'p2'],
      ['p3', 'p4', 'p5', 'p6', 'p7'],
      ['p8', 'p9', 'p10', 'p11', 'p12']
    ])
    expect(pages.flatMap((page) => page.entries.map(({ sequence }) => sequence))).toEqual(
      stored.map(({ sequence }) => sequence)
    )
    expect(pages[0]?.hasEarlier).toBe(false)
    expect(pages[1]?.hasEarlier).toBe(true)
    expect(pages[2]?.hasEarlier).toBe(true)
  })

  it("refuses callers and tokens that do not belong to the bot's current room membership", () => {
    seed()
    append({ id: 'ops-post', groupId: 'group-ops', text: 'Ops words' })
    append({ id: 'secret-post', groupId: 'group-secret', text: 'Secret words' })
    append({ id: 'side-post', groupId: 'group-side', text: 'Side words' })
    append({
      id: 'forge-only',
      groupId: 'group-ops',
      threadId: 'thread-forge-only',
      text: 'Forge words'
    })

    expect(() => read({ callerSessionId: OWNER_SESSION })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ callerSessionId: SCOUT_OLD })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ callerSessionId: GHOST_SESSION })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({}, forge.id)).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ groupId: 'group-secret' })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ groupId: 'group-missing' })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    expect(() => read({ groupId: 'group-ops', threadId: 'thread-forge-only' })).toThrow(
      BOT_GROUP_ROOM_HISTORY_REFUSAL
    )
    expect(() => read({ threadId: 'thread-deploy' })).toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)

    const side = read({ groupId: 'group-side' })
    expect(side.entries.map(({ text }) => text)).toEqual(['Side words'])
    const thread = read({
      callerSessionId: SCOUT_SESSION,
      groupId: 'group-ops',
      threadId: 'thread-deploy'
    })
    expect(thread.entries).toEqual([])
    expect(thread.groupName).toBe('Ops')
    expect(thread.roomName).toBe('Deploy')
  })

  it('reads without changing messages, pending turns, contexts or notifying readers', () => {
    seed()
    append({
      id: 'm1',
      groupId: 'group-ops',
      text: '@Forge prepare',
      turns: [
        turn({
          operationId: 'op-forge',
          botId: forge.id,
          botName: 'Forge',
          sessionId: FORGE_SESSION,
          reply: 'Prepared'
        })
      ]
    })
    const pendingTurn: BotGroupTurn = {
      operationId: 'op-pending',
      botId: scout.id,
      botName: 'Scout',
      avatar: null,
      agent: 'claude',
      sessionId: SCOUT_SESSION
    }
    const pendingContext = '[{"text":"pending"}]'
    append(
      { id: 'm2', groupId: 'group-ops', text: '@Scout later', turns: [pendingTurn] },
      new Map([['op-pending', pendingContext]])
    )
    const before = groups.store.roomMessages('group-ops', undefined, 40)
    const pendingBefore = groups.store.pending().map(({ turn }) => turn.operationId)
    notify.mockClear()

    const history = read({})

    expect(history.entries.map(({ text }) => text)).toEqual([
      '@Forge prepare',
      'Prepared',
      '@Scout later'
    ])
    expect(groups.store.roomMessages('group-ops', undefined, 40)).toEqual(before)
    expect(groups.store.pending().map(({ turn }) => turn.operationId)).toEqual(pendingBefore)
    expect(groups.store.pendingContext('op-pending')).toBe(pendingContext)
    expect(notify).not.toHaveBeenCalled()
  })

  it('leaves ordinary triggers and the @ context-with-history flow intact', async () => {
    seed()
    const group = groups.store.get('group-ops')
    expect(botGroupPostReach('Morning team', 0, group, bots).audience).toEqual([])
    expect(botGroupPostReach('@Scout check the release', 0, group, bots).audience).toEqual([
      scout.id
    ])
    expect(botGroupPostReach('release check @Forge', 0, group, bots).audience).toEqual([forge.id])
    expect(
      botGroupPostReach('Morning team', 0, { ...group, replyMode: { kind: 'all' } }, bots).audience
    ).toEqual([scout.id, forge.id])

    append({
      id: 'm1',
      groupId: 'group-ops',
      text: 'Morning team, release is Friday',
      at: START + 1_000
    })
    append({
      id: 'm2',
      groupId: 'group-ops',
      author: { kind: 'bot', id: scout.id, name: 'Scout' },
      text: '@Forge can you run the tests?',
      at: START + 2_000,
      turns: [
        turn({
          operationId: 'op-forge',
          botId: forge.id,
          botName: 'Forge',
          sessionId: FORGE_SESSION,
          reply: 'Tests pass on main'
        })
      ]
    })
    const ask = append({
      id: 'm3',
      groupId: 'group-ops',
      text: '@Scout give me a risk summary',
      at: START + 3_000
    })

    const reach = botGroupPostReach(ask.text, 0, group, bots)
    expect(reach.audience).toEqual([scout.id])
    const { turns, contexts } = await reserveGroupTurns(
      groups,
      group,
      undefined,
      bots,
      reach.audience
    )
    expect(turns.map(({ botId }) => botId)).toEqual([scout.id])
    const entries = JSON.parse(contexts.get(turns[0]!.operationId) ?? '[]') as BotGroupRoomLine[]
    expect(entries.map(({ sender, text }) => [sender, text])).toEqual([
      ['Owner', 'Morning team, release is Friday'],
      ['Scout', '@Forge can you run the tests?'],
      ['Forge', 'Tests pass on main'],
      ['Owner', '@Scout give me a risk summary']
    ])
    expect(entries.map(({ sequence }) => sequence)).toEqual(
      [...entries].map(({ sequence }) => sequence).toSorted((left, right) => left - right)
    )
    expect(entries.every(({ time }) => !Number.isNaN(Date.parse(time)))).toBe(true)
    expect(entries.at(-1)).toMatchObject({ messageId: 'm3', sequence: ask.sequence })
  })
})
