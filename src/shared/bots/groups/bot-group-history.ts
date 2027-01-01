import { isQuietBotResult, stripQuietBotMarker } from '../../bot-quiet-result'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { fitBotGroupContext, shrinkRoomText } from './bot-group-history-fit'
import { remoteAnswerLines, remoteMemberAsked } from './bot-group-remote-context'

export { BOT_GROUP_CONTEXT_MAX, fitBotGroupContext } from './bot-group-history-fit'
import {
  botGroupTurnReplyText,
  type BotGroupMessage,
  type BotGroupMessageImage
} from './bot-group-schema'

// Room history shared by member turns and on-demand reads: attributed, ordered, deduplicated and
// bounded by characters so a long or busy room never grows a prompt without limit.

export const BOT_GROUP_HISTORY_DEFAULT_LIMIT = 20
export const BOT_GROUP_HISTORY_MAX_LIMIT = 50
export const BOT_GROUP_HISTORY_MAX_CHARS = 48_000
export const BOT_GROUP_HISTORY_ENTRY_MAX_CHARS = 8_000
export const BOT_GROUP_OWNER_LABEL = 'Owner'
export const MOVED_GROUP_TURN = ':moved'
export const BOT_GROUP_ROOM_HISTORY_REFUSAL =
  "Run this from a group room member's chat; it reads only that room's messages."

export type BotGroupHistoryAuthor = BotGroupMessage['author']
export type BotGroupHistoryImage = Pick<BotGroupMessageImage, 'name' | 'path'>

/** One attributed room line: who spoke, when, which post and sequence it was, and its words. */
export type BotGroupRoomLine = {
  author: BotGroupHistoryAuthor
  sender: string
  time: string
  sequence: number
  messageId: string
  text: string
  images?: BotGroupHistoryImage[]
  truncated?: true
}

export type BotGroupRoomHistory = {
  groupId: string
  groupName: string
  threadId?: string
  roomName: string
  entries: BotGroupRoomLine[]
  hasEarlier: boolean
  nextBeforeSequence?: number
  truncated?: true
}

export type BotGroupHistoryBuild = {
  entries: BotGroupRoomLine[]
  truncated: boolean
  /** Older messages were left out to stay under the character limit. */
  omitted: boolean
}

type OrderedMessage = Pick<
  BotGroupMessage,
  | 'id'
  | 'sequence'
  | 'createdAt'
  | 'command'
  | 'text'
  | 'images'
  | 'author'
  | 'turns'
  | 'remoteAsks'
>

/** Room posts in reading order: commands left out, repeated ids kept once (the newest copy wins),
 *  and ties broken by creation time and id so every reader sees the same order. */
export function orderBotGroupMessages<
  T extends Pick<BotGroupMessage, 'id' | 'sequence' | 'createdAt' | 'command'>
>(messages: readonly T[]): T[] {
  const byId = new Map<string, T>()
  for (const message of messages) {
    if (message.command) {
      continue
    }
    const previous = byId.get(message.id)
    if (
      !previous ||
      message.sequence > previous.sequence ||
      (message.sequence === previous.sequence && message.createdAt >= previous.createdAt)
    ) {
      byId.set(message.id, message)
    }
  }
  return [...byId.values()].sort(
    (left, right) =>
      left.sequence - right.sequence ||
      left.createdAt - right.createdAt ||
      (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)
  )
}

/** ISO time of a post; a missing or non-finite timestamp reads as the epoch, never throws. */
export function botGroupLineTime(createdAt: number): string {
  return new Date(Number.isFinite(createdAt) ? createdAt : 0).toISOString()
}

function capText(text: string, maxChars: number | undefined): { text: string; truncated: boolean } {
  if (maxChars === undefined || text.length <= maxChars) {
    return { text, truncated: false }
  }
  return { text: `${sliceAtCodeUnitLimit(text, Math.max(maxChars - 1, 0))}…`, truncated: true }
}

function roomLine(
  message: Pick<BotGroupMessage, 'id' | 'sequence' | 'createdAt'>,
  author: BotGroupHistoryAuthor,
  text: string,
  options: { images?: BotGroupHistoryImage[]; maxChars?: number } = {}
): BotGroupRoomLine {
  const capped = capText(text, options.maxChars)
  return {
    author,
    sender: author.kind === 'owner' ? BOT_GROUP_OWNER_LABEL : author.name,
    time: botGroupLineTime(message.createdAt),
    sequence: message.sequence,
    messageId: message.id,
    text: capped.text,
    ...(options.images?.length ? { images: options.images } : {}),
    ...(capped.truncated ? { truncated: true as const } : {})
  }
}

function postText(message: Pick<BotGroupMessage, 'text' | 'images'>): string {
  return message.text || (message.images?.length ? '(Attached images only.)' : '')
}

function persistedTurnText(turn: BotGroupMessage['turns'][number]): string | null {
  const reply = turn.reply && !isQuietBotResult(turn.reply) ? stripQuietBotMarker(turn.reply) : null
  return botGroupTurnReplyText(reply, turn.answer) ?? null
}

export type BotGroupMessageLineOptions = {
  includePost?: boolean
  /** Completed reply text keyed by operation, as room reservation knows it. */
  completed?: ReadonlyMap<string, string>
  skipBotId?: string
  skipRemoteKey?: string | null
  seenOperations?: Set<string>
  maxChars?: number
}

/** One post's lines: the post (unless skipped), its turns' replies, then remote answers. Own turns
 *  and own remote answers can be skipped; operations already emitted are never repeated. */
export function botGroupMessageLines(
  message: OrderedMessage,
  options: BotGroupMessageLineOptions = {}
): BotGroupRoomLine[] {
  const {
    includePost = true,
    completed,
    skipBotId,
    skipRemoteKey,
    seenOperations,
    maxChars
  } = options
  const lines: BotGroupRoomLine[] = []
  if (includePost) {
    lines.push(
      roomLine(message, message.author, postText(message), {
        images: message.images?.map(({ name, path }) => ({ name, path })),
        maxChars
      })
    )
  }
  for (const turn of message.turns) {
    if (skipBotId !== undefined && turn.botId === skipBotId) {
      continue
    }
    if (seenOperations?.has(turn.operationId)) {
      continue
    }
    const text = completed !== undefined ? completed.get(turn.operationId) : persistedTurnText(turn)
    if (!text || isQuietBotResult(text)) {
      continue
    }
    seenOperations?.add(turn.operationId)
    lines.push(
      roomLine(message, { kind: 'bot', id: turn.botId, name: turn.botName }, text, { maxChars })
    )
  }
  for (const answer of remoteAnswerLines(message, skipRemoteKey ?? null)) {
    lines.push(roomLine(message, answer.author, answer.text, { maxChars }))
  }
  return lines
}

/** What a member has not seen: posts and replies since it was last asked (all, if new), newest kept
 *  under the cap. Local replies are keyed by operation; remote answers ride on their post. A command's
 *  turn read none of the room, so it counts for nothing here. */
export function botGroupContext(
  posts: readonly BotGroupMessage[],
  completed: ReadonlyMap<string, string>,
  member: Pick<{ botId: string; sessionId: string }, 'botId' | 'sessionId'> | { remoteKey: string },
  neverReached?: ReadonlySet<string>
): string {
  const local = 'sessionId' in member ? member : null
  const remoteKey = 'remoteKey' in member ? member.remoteKey : null
  const messages = orderBotGroupMessages(posts)
  // A mark of a turn that never ran marks nothing its member had read.
  const unread = new Set(neverReached)
  messages.forEach(({ turns }) =>
    turns.forEach((turn) => turn.error && unread.add(turn.operationId))
  )
  const seen = messages.findLastIndex((message) =>
    local
      ? message.turns.some(
          (turn) =>
            turn.sessionId === local.sessionId &&
            !turn.mailbox &&
            !unread.has(turn.operationId) &&
            !(
              turn.operationId.endsWith(MOVED_GROUP_TURN) &&
              unread.has(turn.operationId.slice(0, -MOVED_GROUP_TURN.length))
            )
        )
      : remoteMemberAsked(message, remoteKey)
  )
  const seenOperations = new Set<string>()
  const lines = messages.slice(Math.max(seen, 0)).flatMap((message, index) =>
    botGroupMessageLines(message, {
      includePost: !(seen !== -1 && index === 0),
      completed,
      ...(local ? { skipBotId: local.botId } : {}),
      skipRemoteKey: remoteKey,
      seenOperations
    })
  )
  return fitBotGroupContext(lines)
}

/** Recent room messages for on-demand reads: chronological, each line capped, and older messages
 *  dropped whole once the total budget is spent. The newest line is always kept when it fits. */
export function buildBotGroupHistory(
  messages: readonly BotGroupMessage[],
  maxChars = BOT_GROUP_HISTORY_MAX_CHARS
): BotGroupHistoryBuild {
  const seenOperations = new Set<string>()
  const groups = orderBotGroupMessages(messages)
    .map((message) => ({
      lines: botGroupMessageLines(message, {
        seenOperations,
        maxChars: BOT_GROUP_HISTORY_ENTRY_MAX_CHARS
      })
    }))
    .filter(({ lines }) => lines.length > 0)
  let used = 2
  let keptLines = 0
  let omitted = false
  const newestFirst: BotGroupRoomLine[] = []
  for (let groupIndex = groups.length - 1; groupIndex >= 0; groupIndex--) {
    const { lines } = groups[groupIndex]
    const encoded = lines.map((line) => JSON.stringify(line))
    let groupCost = 0
    for (let index = 0; index < lines.length; index++) {
      groupCost += encoded[index].length + (keptLines + index > 0 ? 1 : 0)
    }
    if (used + groupCost <= maxChars) {
      newestFirst.push(...lines.toReversed())
      used += groupCost
      keptLines += lines.length
      continue
    }
    if (keptLines === 0) {
      for (let index = lines.length - 1; index >= 0; index--) {
        const comma = keptLines > 0 ? 1 : 0
        if (used + comma + encoded[index].length <= maxChars) {
          newestFirst.push(lines[index])
          used += comma + encoded[index].length
          keptLines += 1
          continue
        }
        const patch = shrinkRoomText(lines[index], maxChars - used - comma)
        if (patch === null) {
          break
        }
        const saved: BotGroupRoomLine = { ...lines[index], ...patch }
        newestFirst.push(saved)
        used += comma + JSON.stringify(saved).length
        keptLines += 1
        break
      }
      if (groupIndex > 0 || keptLines < lines.length) {
        omitted = true
      }
      break
    }
    omitted = true
    break
  }
  return {
    entries: newestFirst.toReversed(),
    truncated: newestFirst.some((line) => line.truncated === true),
    omitted
  }
}
