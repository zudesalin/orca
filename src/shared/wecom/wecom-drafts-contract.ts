// The WeCom tab's contract between the main-process service bridge and the renderer panel.

export const WECOM_DRAFTS_IPC_CHANNELS = [
  'wecomDrafts:list',
  'wecomDrafts:save',
  'wecomDrafts:done',
  'wecomDrafts:send'
] as const

export const WECOM_DRAFT_ID_PATTERN = /^[A-Za-z0-9_.-]{1,120}$/

export type WecomDraft = {
  id: string
  conversationId: string
  senderName: string
  /** ISO time with an offset; the panel formats it to local time. */
  receivedAt: string
  question: string
  draft: string
}

export type WecomDraftList = {
  drafts: WecomDraft[]
  isSendToWecomEnabled: boolean
}

export type WecomDraftsFailureCode =
  | 'invalid-input'
  | 'token-unavailable'
  | 'unreachable'
  | 'timeout'
  | 'service-error'

export type WecomDraftsResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: WecomDraftsFailureCode; error: string }

export type WecomDraftTextArgs = { id: string; draft: string }
export type WecomDraftIdArgs = { id: string }
