// Calls the local WeCom listener for the renderer: the panel token is read and used here only.
import { readFile } from 'node:fs/promises'
import {
  WECOM_DRAFT_ID_PATTERN,
  type WecomDraft,
  type WecomDraftList,
  type WecomDraftMessage,
  type WecomSentReply,
  type WecomDraftsFailureCode,
  type WecomDraftsResult
} from '../../shared/wecom/wecom-drafts-contract'
import { WECOM_SERVICE_CONFIG, type WecomServiceConfig } from './wecom-service-config'

export type WecomDraftsService = {
  listDrafts: () => Promise<WecomDraftsResult<WecomDraftList>>
  saveDraft: (args: unknown) => Promise<WecomDraftsResult<null>>
  markDraftDone: (args: unknown) => Promise<WecomDraftsResult<null>>
  sendDraft: (args: unknown) => Promise<WecomDraftsResult<null>>
}

type ServiceCall = {
  path: string
  method: 'GET' | 'POST'
  body?: Record<string, unknown>
  timeoutMs: number
}

function failure(code: WecomDraftsFailureCode, error: string): WecomDraftsResult<never> {
  return { ok: false, code, error }
}

function isValidDraftId(draftId: unknown): draftId is string {
  // "." and ".." fit the character set but resolve to a parent path segment.
  return (
    typeof draftId === 'string' && WECOM_DRAFT_ID_PATTERN.test(draftId) && !/^\.+$/.test(draftId)
  )
}

function readField(source: unknown, field: string): unknown {
  return typeof source === 'object' && source !== null
    ? (source as Record<string, unknown>)[field]
    : undefined
}

function textField(source: unknown, field: string): string {
  const value = readField(source, field)
  return typeof value === 'string' ? value : ''
}

/** A draft written before messages were recorded one by one reads as a single message. */
function toDraftMessages(rawDraft: unknown): WecomDraftMessage[] {
  const rawMessages = readField(rawDraft, 'messages')
  const messages: WecomDraftMessage[] = []
  for (const rawMessage of Array.isArray(rawMessages) ? rawMessages : []) {
    const receivedAt = readField(rawMessage, 'receivedAt')
    const text = readField(rawMessage, 'text')
    if (typeof receivedAt === 'string' && typeof text === 'string') {
      messages.push({ receivedAt, text })
    }
  }
  return messages.length > 0
    ? messages
    : [{ receivedAt: textField(rawDraft, 'receivedAt'), text: textField(rawDraft, 'question') }]
}

function toDraftList(payload: unknown): WecomDraftList {
  const rawDrafts = readField(payload, 'drafts')
  const drafts: WecomDraft[] = []
  for (const rawDraft of Array.isArray(rawDrafts) ? rawDrafts : []) {
    const id = readField(rawDraft, 'id')
    // An id the action routes would refuse is dropped here, so the panel never offers dead buttons.
    if (!isValidDraftId(id)) {
      continue
    }
    drafts.push({
      id,
      conversationId: textField(rawDraft, 'conversationId'),
      senderName: textField(rawDraft, 'senderName'),
      receivedAt: textField(rawDraft, 'receivedAt'),
      question: textField(rawDraft, 'question'),
      messages: toDraftMessages(rawDraft),
      draft: textField(rawDraft, 'draft')
    })
  }
  const rawSentReplies = readField(payload, 'sentReplies')
  const sentReplies: WecomSentReply[] = []
  for (const rawSentReply of Array.isArray(rawSentReplies) ? rawSentReplies : []) {
    const id = readField(rawSentReply, 'id')
    if (typeof id !== 'string' || !id) {
      continue
    }
    sentReplies.push({
      id,
      conversationId: textField(rawSentReply, 'conversationId'),
      senderName: textField(rawSentReply, 'senderName'),
      sentAt: textField(rawSentReply, 'sentAt'),
      messages: toDraftMessages(rawSentReply),
      reply: textField(rawSentReply, 'reply')
    })
  }
  return {
    drafts,
    sentReplies,
    isSendToWecomEnabled: readField(payload, 'isSendToWecomEnabled') === true
  }
}

export function createWecomDraftsService(
  config: WecomServiceConfig = WECOM_SERVICE_CONFIG
): WecomDraftsService {
  async function callService(call: ServiceCall): Promise<WecomDraftsResult<unknown>> {
    let panelToken: string
    try {
      panelToken = (await readFile(config.tokenFilePath, 'utf8')).trim()
    } catch {
      return failure('token-unavailable', '读不到本地服务的口令文件，请确认企微监听服务已启动过')
    }
    if (!panelToken) {
      return failure('token-unavailable', '本地服务的口令文件是空的')
    }
    const timeoutSignal = AbortSignal.timeout(call.timeoutMs)
    let response: Response
    try {
      response = await fetch(`${config.serviceBaseUrl}${call.path}`, {
        method: call.method,
        headers: { 'X-Panel-Token': panelToken, 'Content-Type': 'application/json' },
        body: call.body === undefined ? undefined : JSON.stringify(call.body),
        signal: timeoutSignal
      })
    } catch {
      // The caught error can carry request headers; never log or forward it.
      return timeoutSignal.aborted
        ? failure('timeout', '本地服务没有在限定时间内回应')
        : failure('unreachable', '连不上本地企微监听服务，请确认它在运行')
    }
    const payload: unknown = await response.json().catch(() => null)
    if (!response.ok) {
      const serviceError = readField(payload, 'error')
      return failure(
        'service-error',
        typeof serviceError === 'string' && serviceError
          ? serviceError
          : `请求失败（${response.status}）`
      )
    }
    return { ok: true, data: payload }
  }

  async function callDraftAction(
    action: 'save' | 'done' | 'send',
    args: unknown,
    options: { sendsDraftText: boolean; timeoutMs: number }
  ): Promise<WecomDraftsResult<null>> {
    const draftId = readField(args, 'id')
    if (!isValidDraftId(draftId)) {
      return failure('invalid-input', '草稿编号不合法')
    }
    const draftText = readField(args, 'draft')
    if (options.sendsDraftText && typeof draftText !== 'string') {
      return failure('invalid-input', '草稿内容不合法')
    }
    const result = await callService({
      path: `/api/drafts/${encodeURIComponent(draftId)}/${action}`,
      method: 'POST',
      body: options.sendsDraftText ? { draft: draftText } : {},
      timeoutMs: options.timeoutMs
    })
    return result.ok ? { ok: true, data: null } : result
  }

  return {
    listDrafts: async () => {
      const result = await callService({
        path: '/api/drafts',
        method: 'GET',
        timeoutMs: config.defaultTimeoutMs
      })
      return result.ok ? { ok: true, data: toDraftList(result.data) } : result
    },
    saveDraft: (args) =>
      callDraftAction('save', args, { sendsDraftText: true, timeoutMs: config.defaultTimeoutMs }),
    markDraftDone: (args) =>
      callDraftAction('done', args, { sendsDraftText: false, timeoutMs: config.defaultTimeoutMs }),
    sendDraft: (args) =>
      callDraftAction('send', args, { sendsDraftText: true, timeoutMs: config.sendTimeoutMs })
  }
}
