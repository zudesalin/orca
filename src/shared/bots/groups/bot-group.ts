import type { AgentJournalRenderItem } from '../../agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurnOutcome } from '../../agent-session/lifecycle/records/agent-session-turn-record'
import { structuredAgentSessionTurnReply } from '../../agent-session/requests/structured-agent-session-turn-reply'
import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { remoteMemberKey } from './bot-group-mentions'
import type { BotGroup, BotGroupMember } from './bot-group-schema'

export {
  botGroupOperationAdmitted,
  botGroupSendOperation,
  botGroupTurnItems,
  createBotGroupJournalIndexer,
  type BotGroupLiveReader,
  indexBotGroupJournal,
  type BotGroupJournalLookup
} from './bot-group-journal'
export {
  botGroupLatestOperation,
  botGroupOrcaContinue,
  botGroupTurnOperation
} from './bot-group-turn-operations'

export {
  BotGroupCreate,
  BotGroupMemberRead,
  BotGroupRead,
  BotGroupTurnRows,
  BotGroupUpdate,
  BotGroupReorder,
  BotGroupSend,
  BotGroupStop,
  BotGroupNewThread,
  BotGroupRenameThread,
  BotGroupDelete
} from './bot-group-command-schemas'

export {
  readBotGroupDisplayTurn,
  botGroupSavedTurnNoReplyKind,
  botGroupSavedTurnStatus,
  botGroupTurnEndFields,
  botGroupTurnHasSavedEnd,
  type BotGroupSavedTurnNoReplyKind,
  type BotGroupSavedTurnStatus
} from './bot-group-turn-end'

export {
  BOT_GROUP_CONTEXT_MAX,
  BOT_GROUP_HISTORY_DEFAULT_LIMIT,
  BOT_GROUP_HISTORY_ENTRY_MAX_CHARS,
  BOT_GROUP_HISTORY_MAX_CHARS,
  BOT_GROUP_HISTORY_MAX_LIMIT,
  BOT_GROUP_OWNER_LABEL,
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  botGroupContext,
  botGroupLineTime,
  botGroupMessageLines,
  buildBotGroupHistory,
  fitBotGroupContext,
  orderBotGroupMessages,
  type BotGroupHistoryAuthor,
  type BotGroupHistoryBuild,
  type BotGroupHistoryImage,
  type BotGroupMessageLineOptions,
  type BotGroupRoomHistory,
  type BotGroupRoomLine
} from './bot-group-history'

export {
  BotGroupReplyMode,
  botGroupOwnerMessageBlocks,
  botGroupTurnReplyText,
  withBotGroupTurnAnswer
} from './bot-group-schema'
export type {
  BotGroup,
  BotGroupLatest,
  BotGroupMember,
  BotGroupMessage,
  BotGroupMessageImage,
  BotGroupRemoteAsk,
  BotGroupRemoteMember,
  BotGroupThread,
  BotGroupTurn
} from './bot-group-schema'

/** The group and thread behind a room tab, whose entity is the group's id or a thread's. */
export function findBotGroupRoom(
  groups: readonly BotGroup[],
  roomId: string
): { group: BotGroup; threadId: string | undefined } | null {
  for (const group of groups) {
    if (group.id === roomId) {
      return { group, threadId: undefined }
    }
    if (group.threads?.some((thread) => thread.id === roomId)) {
      return { group, threadId: roomId }
    }
  }
  return null
}

/** The group as one room sees it: that room's member sessions in `members`. */
export function botGroupRoom(group: BotGroup, threadId: string | undefined): BotGroup {
  if (!threadId) {
    return group
  }
  const thread = group.threads?.find((thread) => thread.id === threadId)
  if (!thread) {
    throw new Error('This thread is no longer in the group.')
  }
  return { ...group, members: thread.members }
}

/** The room a current or former member session belongs to: the original room's (no threadId) or
 *  a thread's. For history only; access follows current members. */
export function findBotGroupRoomOfSession(
  groups: readonly BotGroup[],
  sessionId: string
): { group: BotGroup; threadId: string | undefined } | null {
  const holds = (room: Pick<BotGroup, 'members' | 'formerSessionIds'>) =>
    room.members.some((member) => member.sessionId === sessionId) ||
    room.formerSessionIds?.includes(sessionId) === true
  for (const group of groups) {
    if (holds(group)) {
      return { group, threadId: undefined }
    }
    const thread = group.threads?.find(holds)
    if (thread) {
      return { group, threadId: thread.id }
    }
  }
  return null
}

/** Every session that is or was a member of these rooms: the chats a group's items come from. */
export function botGroupSessionIds(
  rooms: readonly Pick<BotGroup, 'members' | 'formerSessionIds'>[]
): string[] {
  return rooms.flatMap((room) => [
    ...room.members.map((member) => member.sessionId),
    ...(room.formerSessionIds ?? [])
  ])
}

/** Every room's members: the original room's, then each thread's. */
export function botGroupRoomMembers(
  group: Pick<BotGroup, 'members' | 'threads'>
): BotGroupMember[][] {
  return [group.members, ...(group.threads ?? []).map((thread) => thread.members)]
}

/** A group member's own native session, as opposed to Home or any other chat. */
export function isBotGroupMemberSession(sessionId: string | null | undefined): sessionId is string {
  return sessionId?.startsWith('bot-group-member-') === true
}

/** A group thread room's id, as opposed to the group's original room id. */
export function isBotGroupThreadId(roomId: string | null | undefined): roomId is string {
  return roomId?.startsWith('bot-group-thread-') === true
}

const WOKEN_OPERATION_PREFIX = 'woken:'

/** The room's operation id for a turn a member opened on its own, which no send in its chat has. */
export const botGroupWokenOperation = (sessionId: string, turnItemId: string): string =>
  `${WOKEN_OPERATION_PREFIX}${sessionId}:${turnItemId}`

/** What a turn leaves on its post once its answer is a line of its own; clients read both as one. */
export const MOVED_GROUP_TURN = ':moved'

export const isBotGroupWokenOperation = (operationId: string): boolean =>
  operationId.startsWith(WOKEN_OPERATION_PREFIX)

/** The group room seat an automation's bot target runs in, if it runs in one. */
export function botGroupRoomSeatOfTarget(
  target: { runsIn: string; chat?: { sessionId: string } } | undefined
): string | undefined {
  const seat = target?.runsIn === 'chat' ? target.chat?.sessionId : undefined
  return isBotGroupMemberSession(seat) ? seat : undefined
}

/** A remote member's id in mentions and reply audiences: bot ids are unique only per computer. */
export const botGroupRemoteKey = remoteMemberKey

export function botGroupCompletedText(items: readonly AgentJournalRenderItem[]): string | null {
  return botGroupCompletedReply(items)?.text ?? null
}

/** A turn's finished reply (`text` cut for room history, `full` whole) and when it finished; null
 *  until it completes with text. */
export function botGroupCompletedReply(
  items: readonly AgentJournalRenderItem[]
): { text: string; full: string; completedAt: number | undefined } | null {
  const turn = items.find((item) => item.body.kind === 'turn')
  if (turn?.body.kind !== 'turn' || turn.body.state !== 'completed') {
    return null
  }
  if (turn.body.outcome !== undefined && readAgentJournalTurnOutcome(turn.body) !== 'success') {
    return null
  }
  const completedAt = turn.body.completedAt
  const { botProse: full } = structuredAgentSessionTurnReply(items, turn.itemId)
  return full ? { text: sliceTailAtCodeUnitLimit(full, 16_000), full, completedAt } : null
}
