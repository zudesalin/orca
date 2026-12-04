import type {
  WecomDraft,
  WecomDraftMessage,
  WecomSentReply
} from '../../../../shared/wecom/wecom-drafts-contract'
import { WECOM_COPY } from './wecom-copy'

export type WecomConversation = {
  conversationKey: string
  senderName: string
  draftsOldestFirst: WecomDraft[]
  /** The owner's latest sent replies in this conversation, shown above the pending drafts. */
  sentRepliesOldestFirst: WecomSentReply[]
  /** Unanswered messages across this conversation's drafts: what its badge counts. */
  pendingMessageCount: number
  latestMessage: WecomDraftMessage
}

function conversationKeyOf(source: { conversationId: string; senderName: string }): string {
  return source.conversationId || `sender:${source.senderName}`
}

function sentTimeMs(sentReply: WecomSentReply): number {
  const timeMs = new Date(sentReply.sentAt).getTime()
  return Number.isNaN(timeMs) ? 0 : timeMs
}

function receivedTimeMs(timed: { receivedAt: string }): number {
  const timeMs = new Date(timed.receivedAt).getTime()
  return Number.isNaN(timeMs) ? 0 : timeMs
}

export function countWecomPendingMessages(drafts: readonly WecomDraft[]): number {
  return drafts.reduce((count, draft) => count + draft.messages.length, 0)
}

/**
 * One row per conversationId that has a pending draft; whoever wrote most recently comes first.
 * A conversation with sent replies only gets no row, so the list stays the to-do list.
 */
export function groupWecomConversations(
  drafts: readonly WecomDraft[],
  sentReplies: readonly WecomSentReply[]
): WecomConversation[] {
  const draftsByConversationKey = new Map<string, WecomDraft[]>()
  for (const draft of drafts) {
    const conversationKey = conversationKeyOf(draft)
    const conversationDrafts = draftsByConversationKey.get(conversationKey)
    if (conversationDrafts) {
      conversationDrafts.push(draft)
    } else {
      draftsByConversationKey.set(conversationKey, [draft])
    }
  }
  const conversations: WecomConversation[] = []
  for (const [conversationKey, conversationDrafts] of draftsByConversationKey) {
    const draftsOldestFirst = [...conversationDrafts].sort(
      (left, right) => receivedTimeMs(left) - receivedTimeMs(right)
    )
    const latestDraft = draftsOldestFirst.at(-1)
    const latestMessage = draftsOldestFirst
      .flatMap((draft) => draft.messages)
      .sort((left, right) => receivedTimeMs(left) - receivedTimeMs(right))
      .at(-1)
    if (!latestDraft || !latestMessage) {
      continue
    }
    conversations.push({
      conversationKey,
      senderName: latestDraft.senderName || WECOM_COPY.unknownSender,
      draftsOldestFirst,
      sentRepliesOldestFirst: sentReplies
        .filter((sentReply) => conversationKeyOf(sentReply) === conversationKey)
        .sort((left, right) => sentTimeMs(left) - sentTimeMs(right)),
      pendingMessageCount: countWecomPendingMessages(draftsOldestFirst),
      latestMessage
    })
  }
  return conversations.sort(
    (left, right) => receivedTimeMs(right.latestMessage) - receivedTimeMs(left.latestMessage)
  )
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')

/** Local time, "MM-DD HH:mm", for a received or a sent time; empty for an unparseable value. */
export function formatWecomMessageTime(isoTime: string): string {
  const receivedDate = new Date(isoTime)
  if (Number.isNaN(receivedDate.getTime())) {
    return ''
  }
  return (
    `${twoDigits(receivedDate.getMonth() + 1)}-${twoDigits(receivedDate.getDate())} ` +
    `${twoDigits(receivedDate.getHours())}:${twoDigits(receivedDate.getMinutes())}`
  )
}

/** Local time as a chat list shows it: "HH:mm" today, "MM-DD" otherwise. */
export function formatWecomContactTime(receivedAt: string, now: Date = new Date()): string {
  const receivedDate = new Date(receivedAt)
  if (Number.isNaN(receivedDate.getTime())) {
    return ''
  }
  return receivedDate.toDateString() === now.toDateString()
    ? `${twoDigits(receivedDate.getHours())}:${twoDigits(receivedDate.getMinutes())}`
    : `${twoDigits(receivedDate.getMonth() + 1)}-${twoDigits(receivedDate.getDate())}`
}
