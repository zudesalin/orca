import type { WecomDraft } from '../../../../shared/wecom/wecom-drafts-contract'
import { WECOM_COPY } from './wecom-copy'

export type WecomConversation = {
  conversationKey: string
  senderName: string
  draftsOldestFirst: WecomDraft[]
  latestDraft: WecomDraft
}

function conversationKeyOf(draft: WecomDraft): string {
  return draft.conversationId || `sender:${draft.senderName}`
}

function receivedTimeMs(draft: WecomDraft): number {
  const timeMs = new Date(draft.receivedAt).getTime()
  return Number.isNaN(timeMs) ? 0 : timeMs
}

/** One row per conversationId; whoever wrote most recently comes first. */
export function groupWecomConversations(drafts: readonly WecomDraft[]): WecomConversation[] {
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
    if (!latestDraft) {
      continue
    }
    conversations.push({
      conversationKey,
      senderName: latestDraft.senderName || WECOM_COPY.unknownSender,
      draftsOldestFirst,
      latestDraft
    })
  }
  return conversations.sort(
    (left, right) => receivedTimeMs(right.latestDraft) - receivedTimeMs(left.latestDraft)
  )
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')

/** Local time, "MM-DD HH:mm"; empty for an unparseable value. */
export function formatWecomReceivedAt(receivedAt: string): string {
  const receivedDate = new Date(receivedAt)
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
