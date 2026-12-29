import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as z from 'zod'
import {
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  type BotGroupMemberRead,
  type BotGroupRoomHistory
} from '../../../../shared/bots/groups/bot-group'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_TOKEN_ENDED } from '../../../bots/access/bot-of-caller'
import { runtimeBotGroups } from '../../../bots/groups/bot-group-runtime'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../core'
import { BOT_GROUP_METHODS } from './bots/groups/bot-groups'

const SCOUT_SESSION = 'bot-group-member-scout-room'
const FORGE_SESSION = 'bot-group-member-forge-room'
const SECRET_SESSION = 'bot-group-member-forge-secret'
const OWNER_SESSION = 'owner-chat'

type MemberReadMethod = {
  params: { parse: (value: unknown) => z.infer<typeof BotGroupMemberRead> }
  handler: (
    params: z.infer<typeof BotGroupMemberRead>,
    context: RpcContext
  ) => Promise<BotGroupRoomHistory> | BotGroupRoomHistory
}

let directory: string
let db: OrchestrationDb
let runtime: unknown
let history: MemberReadMethod

const makeBot = (id: string, name: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: history reads only the bot's id and name.
  ({ id, name, avatar: null, agent: 'claude' }) as unknown as Bot

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'orca-group-history-rpc-'))
  db = new OrchestrationDb(join(directory, 'orchestration.db'))
  const bots = [makeBot('bot-scout', 'Scout'), makeBot('bot-forge', 'Forge')]
  runtime = {
    parts: {
      orchestration: { getOrchestrationDb: () => db },
      bots: { records: { assertEnabled: () => {}, enabled: () => true, list: () => bots } }
    },
    notifyBotGroupsChanged: () => {}
  }
  vi.spyOn(botToolRelay, 'botOf').mockImplementation((token) =>
    token === 'token-scout' ? 'bot-scout' : token === 'token-forge' ? 'bot-forge' : null
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the room store reads only these stubbed runtime ports.
  const groups = runtimeBotGroups(runtime as unknown as OrcaRuntimeService)
  groups.store.put({
    id: 'group-ops',
    name: 'Ops',
    hostId: 'local',
    revision: 1,
    folder: '/work/ops',
    folderWorkspaceId: 'folder:ops',
    createdAt: 0,
    members: [
      { botId: 'bot-scout', sessionId: SCOUT_SESSION },
      { botId: 'bot-forge', sessionId: FORGE_SESSION }
    ],
    replyMode: { kind: 'mentions' }
  })
  groups.store.put({
    id: 'group-secret',
    name: 'Secret',
    hostId: 'local',
    revision: 1,
    folder: '/work/secret',
    folderWorkspaceId: 'folder:secret',
    createdAt: 0,
    members: [{ botId: 'bot-forge', sessionId: SECRET_SESSION }],
    replyMode: { kind: 'mentions' }
  })
  groups.store.append({
    id: 'm1',
    groupId: 'group-ops',
    author: { kind: 'owner' },
    text: 'Ship Friday',
    createdAt: 1_700_000_000_000,
    turns: []
  })
  groups.store.append({
    id: 'secret-1',
    groupId: 'group-secret',
    author: { kind: 'owner' },
    text: 'Do not leak',
    createdAt: 1_700_000_001_000,
    turns: []
  })
  const found = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.history')
  if (!found) {
    throw new Error('missing bots.groups.history')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the test calls the one member-read method with its own schema.
  history = found as unknown as MemberReadMethod
})

afterEach(() => {
  db.close()
  rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

async function call(params: unknown, pairedDeviceId?: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only the runtime and paired device.
  const context = { runtime, pairedDeviceId } as unknown as RpcContext
  return await history.handler(history.params.parse(params), context)
}

describe('bots.groups.history', () => {
  it("lets a bot read its own room with its run's token and chat", async () => {
    const result = await call({
      callerSessionId: SCOUT_SESSION,
      botToken: 'token-scout'
    })
    expect(result).toMatchObject({
      groupId: 'group-ops',
      groupName: 'Ops',
      roomName: 'Ops',
      hasEarlier: false
    })
    expect(result.entries.map(({ sender, text }) => [sender, text])).toEqual([
      ['Owner', 'Ship Friday']
    ])
  })

  it('refuses a paired device, an owner, and an ended token', async () => {
    await expect(
      call({ callerSessionId: SCOUT_SESSION, botToken: 'token-scout' }, 'phone')
    ).rejects.toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    await expect(call({ callerSessionId: SCOUT_SESSION })).rejects.toThrow(
      BOT_GROUP_ROOM_HISTORY_REFUSAL
    )
    await expect(call({ callerSessionId: SCOUT_SESSION, botToken: 'token-gone' })).rejects.toThrow(
      BOT_TOKEN_ENDED
    )
  })

  it("refuses another bot's token, a non-member chat, and another group's room", async () => {
    await expect(call({ callerSessionId: SCOUT_SESSION, botToken: 'token-forge' })).rejects.toThrow(
      BOT_GROUP_ROOM_HISTORY_REFUSAL
    )
    await expect(call({ callerSessionId: OWNER_SESSION, botToken: 'token-scout' })).rejects.toThrow(
      BOT_GROUP_ROOM_HISTORY_REFUSAL
    )
    await expect(
      call({ callerSessionId: SCOUT_SESSION, botToken: 'token-scout', groupId: 'group-secret' })
    ).rejects.toThrow(BOT_GROUP_ROOM_HISTORY_REFUSAL)
    await expect(
      call({ callerSessionId: SCOUT_SESSION, botToken: 'token-scout', limit: 51 })
    ).rejects.toThrow()
  })

  it('keeps the owner room read closed to bot callers', async () => {
    const read = BOT_GROUP_METHODS.find((method) => method.name === 'bots.groups.read')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the owner guard reads only the caller kind.
    const context = { runtime, caller: { kind: 'bot' } } as unknown as RpcContext
    const handler = read?.handler as (params: unknown, context: RpcContext) => Promise<unknown>
    await expect(handler({ groupId: 'group-ops' }, context)).rejects.toThrow(
      'Use the group chat as its human owner. Bots use the explicit question or handoff action.'
    )
  })
})
