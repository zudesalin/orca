import type { z } from 'zod'
import {
  BOT_GROUP_HISTORY_DEFAULT_LIMIT,
  BOT_GROUP_HISTORY_MAX_LIMIT,
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  buildBotGroupHistory,
  type BotGroupMemberRead,
  type BotGroupRoomHistory
} from '../../../shared/bots/groups/bot-group'
import type { BotGroupRuntime } from './bot-group-runtime'
import { botGroupRoomTitle } from './bot-group-member-chat-names'
import { InvalidArgumentError } from '../../runtime/rpc/core'

/** The room's recent messages, chronological and bounded, for a current member of that room. Reads
 *  only: no follow-up, pending context, remote-answer or delivery state is changed. */
export function readBotGroupMemberHistory(
  groups: BotGroupRuntime,
  params: z.infer<typeof BotGroupMemberRead>,
  options: { tokenBotId: string }
): BotGroupRoomHistory {
  const refuse = (): never => {
    throw new InvalidArgumentError(BOT_GROUP_ROOM_HISTORY_REFUSAL)
  }
  const caller = groups.store.memberOf(params.callerSessionId)
  if (!caller || caller.member.botId !== options.tokenBotId) {
    return refuse()
  }
  if (params.groupId === undefined && params.threadId !== undefined) {
    return refuse()
  }
  const targetGroupId = params.groupId ?? caller.group.id
  const targetThreadId = params.groupId === undefined ? caller.threadId : params.threadId
  let room
  try {
    room = groups.store.room(targetGroupId, targetThreadId)
  } catch {
    return refuse()
  }
  if (!room.members.some((member) => member.botId === options.tokenBotId)) {
    return refuse()
  }
  const limit = params.limit ?? BOT_GROUP_HISTORY_DEFAULT_LIMIT
  if (!Number.isInteger(limit) || limit < 1 || limit > BOT_GROUP_HISTORY_MAX_LIMIT) {
    return refuse()
  }
  const page = groups.store.roomMessages(
    targetGroupId,
    targetThreadId,
    limit + 1,
    params.beforeSequence ?? Number.MAX_SAFE_INTEGER
  )
  const hasMoreByLimit = page.length > limit
  const selected = hasMoreByLimit ? page.slice(page.length - limit) : page
  const built = buildBotGroupHistory(selected)
  const cursor = built.entries[0]?.sequence ?? selected[0]?.sequence
  const hasEarlier =
    hasMoreByLimit ||
    (cursor !== undefined &&
      groups.store.roomMessages(targetGroupId, targetThreadId, 1, cursor).length > 0)
  return {
    groupId: room.id,
    groupName: room.name,
    ...(targetThreadId ? { threadId: targetThreadId } : {}),
    roomName: botGroupRoomTitle(room, targetThreadId),
    entries: built.entries,
    hasEarlier,
    ...(hasEarlier && cursor !== undefined ? { nextBeforeSequence: cursor } : {}),
    ...(built.truncated ? { truncated: true as const } : {})
  }
}
