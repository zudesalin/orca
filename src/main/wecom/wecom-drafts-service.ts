// Calls the local WeCom listener for the renderer: the panel token is read and used here only.
import { readFile } from 'node:fs/promises'
import {
  WECOM_DRAFT_ID_PATTERN,
  WECOM_IMAGE_FILE_NAME_PATTERN,
  WECOM_SEND_IMAGE_DATA_URL_PATTERN,
  WECOM_SEND_MAX_IMAGES,
  WECOM_SEND_MAX_IMAGE_BYTES,
  type WecomDraft,
  type WecomDraftList,
  type WecomDraftMessage,
  type WecomSentReply,
  type WecomDraftsFailureCode,
  type WecomDraftsResult
} from '../../shared/wecom/wecom-drafts-contract'
import {
  findPanelTokenFilePath,
  WECOM_SERVICE_CONFIG,
  type WecomServiceConfig
} from './wecom-service-config'

export type WecomDraftsService = {
  listDrafts: () => Promise<WecomDraftsResult<WecomDraftList>>
  saveDraft: (args: unknown) => Promise<WecomDraftsResult<null>>
  markDraftDone: (args: unknown) => Promise<WecomDraftsResult<null>>
  sendDraft: (args: unknown) => Promise<WecomDraftsResult<null>>
  /** Resolves to a data URL, so the renderer never needs the token to show an image. */
  fetchImage: (args: unknown) => Promise<WecomDraftsResult<string>>
}

const IMAGE_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp'])
// The listener skips images above 15 MB.
const MAX_IMAGE_BYTES = 15 * 1024 * 1024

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readField(source: unknown, field: string): unknown {
  return isRecord(source) ? source[field] : undefined
}

function textField(source: unknown, field: string): string {
  const value = readField(source, field)
  return typeof value === 'string' ? value : ''
}

function isValidImageFileName(fileName: unknown): fileName is string {
  return typeof fileName === 'string' && WECOM_IMAGE_FILE_NAME_PATTERN.test(fileName)
}

/** A draft written before messages were recorded one by one reads as a single message. */
function toDraftMessages(rawDraft: unknown): WecomDraftMessage[] {
  const rawMessages = readField(rawDraft, 'messages')
  const messages: WecomDraftMessage[] = []
  for (const rawMessage of Array.isArray(rawMessages) ? rawMessages : []) {
    const receivedAt = readField(rawMessage, 'receivedAt')
    const text = readField(rawMessage, 'text')
    if (typeof receivedAt !== 'string' || typeof text !== 'string') {
      continue
    }
    const rawImageFileNames = readField(rawMessage, 'imageFileNames')
    const imageFileNames = Array.isArray(rawImageFileNames)
      ? rawImageFileNames.filter(isValidImageFileName)
      : []
    messages.push(
      imageFileNames.length > 0 ? { receivedAt, text, imageFileNames } : { receivedAt, text }
    )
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
  async function requestService(call: ServiceCall): Promise<WecomDraftsResult<Response>> {
    const tokenFilePath = await findPanelTokenFilePath(config.botsDirectory)
    const panelToken = tokenFilePath
      ? await readFile(tokenFilePath, 'utf8').then(
          (text) => text.trim(),
          () => undefined
        )
      : undefined
    if (panelToken === undefined) {
      return failure('token-unavailable', '读不到本地服务的口令文件，请确认微信监听服务已启动过')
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
        : failure('unreachable', '连不上本地微信监听服务，请确认它在运行')
    }
    return { ok: true, data: response }
  }

  async function callService(call: ServiceCall): Promise<WecomDraftsResult<unknown>> {
    const requested = await requestService(call)
    if (!requested.ok) {
      return requested
    }
    const response = requested.data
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
    action: 'save' | 'done',
    args: unknown,
    options: { sendsDraftText: boolean }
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
      timeoutMs: config.defaultTimeoutMs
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
    saveDraft: (args) => callDraftAction('save', args, { sendsDraftText: true }),
    markDraftDone: (args) => callDraftAction('done', args, { sendsDraftText: false }),
    sendDraft: async (args) => {
      const draftId = readField(args, 'id')
      if (!isValidDraftId(draftId)) {
        return failure('invalid-input', '草稿编号不合法')
      }
      const draftText = readField(args, 'draft')
      if (typeof draftText !== 'string') {
        return failure('invalid-input', '草稿内容不合法')
      }
      const rawImages = readField(args, 'imageDataUrls')
      const imageDataUrls: string[] = []
      if (rawImages !== undefined) {
        if (!Array.isArray(rawImages)) {
          return failure('invalid-input', '图片内容不合法（仅支持 PNG/JPEG/GIF/WebP）')
        }
        if (rawImages.length > WECOM_SEND_MAX_IMAGES) {
          return failure('invalid-input', `一次最多发送 ${WECOM_SEND_MAX_IMAGES} 张图片`)
        }
        for (const rawImage of rawImages) {
          if (typeof rawImage !== 'string' || !WECOM_SEND_IMAGE_DATA_URL_PATTERN.test(rawImage)) {
            return failure('invalid-input', '图片内容不合法（仅支持 PNG/JPEG/GIF/WebP）')
          }
          const base64Bytes = rawImage.slice(rawImage.indexOf(',') + 1).replace(/\s+/g, '')
          const padding = base64Bytes.endsWith('==') ? 2 : base64Bytes.endsWith('=') ? 1 : 0
          if (Math.floor((base64Bytes.length * 3) / 4) - padding > WECOM_SEND_MAX_IMAGE_BYTES) {
            return failure('invalid-input', '单张图片不能超过 8MB')
          }
          imageDataUrls.push(rawImage)
        }
      }
      if (!draftText.trim() && imageDataUrls.length === 0) {
        return failure('invalid-input', '草稿内容为空，请先填写回复或添加图片')
      }
      const body: Record<string, unknown> = { draft: draftText }
      if (imageDataUrls.length > 0) {
        body.imageDataUrls = imageDataUrls
      }
      const result = await callService({
        path: `/api/drafts/${encodeURIComponent(draftId)}/send`,
        method: 'POST',
        body,
        timeoutMs: config.sendTimeoutMs
      })
      return result.ok ? { ok: true, data: null } : result
    },
    fetchImage: async (args) => {
      const fileName = readField(args, 'fileName')
      if (!isValidImageFileName(fileName)) {
        return failure('invalid-input', '图片文件名不合法')
      }
      const requested = await requestService({
        path: `/api/images/${fileName}`,
        method: 'GET',
        timeoutMs: config.defaultTimeoutMs
      })
      if (!requested.ok) {
        return requested
      }
      const response = requested.data
      const contentType = response.headers.get('Content-Type') ?? ''
      if (!response.ok || !IMAGE_CONTENT_TYPES.has(contentType)) {
        return failure('service-error', `取不到图片（${response.status}）`)
      }
      const imageBytes = Buffer.from(await response.arrayBuffer())
      if (imageBytes.length > MAX_IMAGE_BYTES) {
        return failure('service-error', '图片太大')
      }
      return { ok: true, data: `data:${contentType};base64,${imageBytes.toString('base64')}` }
    }
  }
}
