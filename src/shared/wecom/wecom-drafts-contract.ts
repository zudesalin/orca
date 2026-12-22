// The WeCom tab's contract between the main-process service bridge and the renderer panel.

export const WECOM_DRAFTS_IPC_CHANNELS = [
  'wecomDrafts:list',
  'wecomDrafts:save',
  'wecomDrafts:done',
  'wecomDrafts:send',
  'wecomDrafts:image',
  'wecomDrafts:aiCatalog',
  'wecomDrafts:suggest'
] as const

export const WECOM_DRAFT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,120}$/

/** The listener saves received images as `<conversationId>-<YYYYMMDDHHMMSS>-<n>.<ext>`. */
export const WECOM_IMAGE_FILE_NAME_PATTERN =
  /^[A-Za-z0-9_]{1,80}-[0-9]{14}-[0-9]{1,3}\.(jpg|png|gif|webp)$/

/** One message the other person sent; `receivedAt` is an ISO time with an offset. */
export type WecomDraftMessage = {
  receivedAt: string
  text: string
  /** Images this message carried, by file name in the listener's image folder; absent when none. */
  imageFileNames?: string[]
}

export type WecomDraft = {
  id: string
  conversationId: string
  senderName: string
  /** When the first unanswered message arrived; ISO time with an offset. */
  receivedAt: string
  question: string
  /** The unanswered messages this draft replies to, oldest first; never empty. */
  messages: WecomDraftMessage[]
  draft: string
}

/** A reply the owner sent from this tab, with the messages it answered. */
export type WecomSentReply = {
  id: string
  conversationId: string
  senderName: string
  /** ISO time with an offset. */
  sentAt: string
  /** Oldest first; never empty. */
  messages: WecomDraftMessage[]
  reply: string
}

export type WecomDraftList = {
  drafts: WecomDraft[]
  /** The latest few sent replies of each conversation that has a pending draft, oldest first. */
  sentReplies: WecomSentReply[]
  isSendToWecomEnabled: boolean
}

export type WecomDraftsFailureCode =
  | 'invalid-input'
  | 'token-unavailable'
  | 'unreachable'
  | 'timeout'
  | 'service-error'
  | 'ai-unavailable'
  | 'ai-failed'

export type WecomDraftsResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: WecomDraftsFailureCode; error: string }

export type WecomDraftTextArgs = { id: string; draft: string }
export type WecomDraftIdArgs = { id: string }
export type WecomImageArgs = { fileName: string }

export const WECOM_SEND_MAX_IMAGES = 4
export const WECOM_SEND_MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const WECOM_SEND_IMAGE_DATA_URL_PATTERN =
  /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/

export type WecomDraftSendArgs = {
  id: string
  draft: string
  /** Outbound images as data URLs; the listener accepts at most 4, 8 MB each. */
  imageDataUrls?: string[]
}

/** One model an AI suggestion can run on, mirroring the commit-message model catalog. */
export type WecomDraftAiModelOption = {
  id: string
  label: string
  description?: string
}

export type WecomDraftAiAgentOption = {
  id: string
  label: string
  models: WecomDraftAiModelOption[]
  defaultModelId: string
}

export type WecomDraftAiCatalog = {
  agents: WecomDraftAiAgentOption[]
  defaultAgentId: string | null
  defaultModelId: string | null
}

export type WecomDraftAiSuggestArgs = {
  senderName: string
  messages: { receivedAt: string; text: string }[]
  presetName: string
  presetInstruction: string
  currentDraft: string
  agentId: string
  model: string
}

export type WecomDraftAiSuggestion = {
  text: string
  agentId: string
  agentLabel: string
  model: string
  elapsedMs: number
}
