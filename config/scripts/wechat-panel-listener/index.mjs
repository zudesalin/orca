#!/usr/bin/env node
// Personal WeChat (iLink) listener for Orca's bot right-sidebar panel.
// Serves the same local panel HTTP contract on 127.0.0.1:47823 as the WeCom listener
// and writes the panel token where Orca already looks for it.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CHANNEL_VERSION,
  DEFAULT_ILINK_BASE_URL,
  MAX_REPLY_BYTES,
  chunkTextByBytes,
  conversationIdFor,
  downloadImage,
  ilinkErrorCode,
  ilinkErrorHint,
  ilinkGetJson,
  ilinkPost,
  imageItemsFromMessage,
  parseIlinkBody,
  sniffImageExtension,
  textFromItems
} from './ilink-api.mjs'
import { jsonResponse, panelTokenMatches, readRequestBody } from './panel-http.mjs'

const DEFAULT_PORT = 47823
const DEFAULT_BOT_NAME = 'wechat'
const LISTENER_DIR_NAME = 'wecom-listener'
const GET_UPDATES_TIMEOUT_MS = 35_000
const SEND_MESSAGE_TIMEOUT_MS = 15_000
const POLL_ERROR_BACKOFF_MS = 5_000
const POLL_EXPIRED_BACKOFF_MS = 60_000
const RECENT_SENT_REPLIES_PER_CONVERSATION = 5

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name, fallback) => {
  const index = args.indexOf(name)
  return index !== -1 && args[index + 1] ? args[index + 1] : fallback
}

if (flag('--help') || flag('-h')) {
  console.log(`Usage: node index.mjs [--login] [--port ${DEFAULT_PORT}] [--bot <name>] [--state-dir <dir>]

  --login            扫码登录个人微信（iLink），把凭据保存到状态目录
  --port <port>      监听端口，默认 ${DEFAULT_PORT}
  --bot <name>       bot 目录名，默认 ${DEFAULT_BOT_NAME}（token 写到 ~/.orca/bots/<name>/${LISTENER_DIR_NAME}/panel-token.txt）
  --state-dir <dir>  覆盖状态目录（默认 ~/.orca/bots/<name>/${LISTENER_DIR_NAME}）
  --mock-ilink <url> 仅测试用：覆盖 iLink 接口地址
`)
  process.exit(0)
}

const port = Number(option('--port', process.env.ORCA_WECHAT_PANEL_PORT || DEFAULT_PORT))
const botName = option('--bot', process.env.ORCA_WECHAT_BOT_NAME || DEFAULT_BOT_NAME)
const stateDir = option(
  '--state-dir',
  process.env.ORCA_WECHAT_LISTENER_DIR ||
    join(homedir(), '.orca', 'bots', botName, LISTENER_DIR_NAME)
)
const mockIlinkBaseUrl = option('--mock-ilink', '')
const credentialsPath = join(stateDir, 'ilink-credentials.json')
const statePath = join(stateDir, 'state.json')
const tokenPath = join(stateDir, 'panel-token.txt')
const imageDir = join(stateDir, 'images')

const sleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) {
      return resolve()
    }
    const timer = setTimeout(done, ms)
    function done() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', done)
      resolve()
    }
    signal?.addEventListener('abort', done, { once: true })
  })

const ensureDir = async (dir) => {
  await mkdir(dir, { recursive: true, mode: 0o700 })
}

const writeJsonAtomic = async (filePath, value) => {
  const tempPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(tempPath, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  await rename(tempPath, filePath)
}

const readJson = async (filePath, fallback) => {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

const createInitialState = () => ({
  cursor: '',
  seq: 1,
  drafts: [],
  sentReplies: [],
  conversations: {}
})

const loadState = async () => {
  const loaded = await readJson(statePath, null)
  if (!loaded || typeof loaded !== 'object') {
    return createInitialState()
  }
  return { ...createInitialState(), ...loaded }
}

const loadCredentials = async () => {
  if (process.env.WECHAT_ILINK_BOT_TOKEN) {
    return {
      baseUrl: mockIlinkBaseUrl || process.env.WECHAT_ILINK_BASE_URL || DEFAULT_ILINK_BASE_URL,
      botToken: process.env.WECHAT_ILINK_BOT_TOKEN,
      botId: process.env.WECHAT_ILINK_BOT_ID || '',
      ilinkUserId: process.env.WECHAT_ILINK_USER_ID || ''
    }
  }
  const saved = await readJson(credentialsPath, null)
  if (!saved || typeof saved !== 'object' || !saved.botToken) {
    return null
  }
  return {
    baseUrl: mockIlinkBaseUrl || saved.baseUrl || DEFAULT_ILINK_BASE_URL,
    botToken: saved.botToken,
    botId: saved.botId || '',
    ilinkUserId: saved.ilinkUserId || ''
  }
}

const runLogin = async () => {
  await ensureDir(stateDir)
  const baseUrl = mockIlinkBaseUrl || DEFAULT_ILINK_BASE_URL
  const started = await ilinkGetJson({
    baseUrl,
    endpoint: 'ilink/bot/get_bot_qrcode?bot_type=3',
    timeoutMs: 15_000
  })
  const qrSource = started?.data ?? started
  const qrcode = qrSource?.qrcode
  const qrContent = qrSource?.qrcode_img_content ?? qrSource?.qrcode_url
  if (!qrcode || !qrContent) {
    throw new Error('iLink 没有返回二维码')
  }
  console.log('请用微信扫描下面的二维码（5 分钟内有效）：')
  console.log(qrContent)
  let currentBaseUrl = baseUrl
  const deadline = Date.now() + 5 * 60_000
  while (Date.now() < deadline) {
    let statusBody
    try {
      statusBody = await ilinkGetJson({
        baseUrl: currentBaseUrl,
        endpoint: `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(qrcode)}`,
        timeoutMs: 35_000
      })
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        continue
      }
      throw error
    }
    const source = statusBody?.data ?? statusBody
    const status = source?.status
    if (status === 'scaned_but_redirect') {
      const redirect = source?.redirect_host
      if (redirect) {
        currentBaseUrl = redirect.startsWith('http') ? redirect : `https://${redirect}`
      }
      console.log('已扫码，正在切换登录节点…')
      continue
    }
    if (status === 'scaned') {
      console.log('已扫码，请在手机上确认登录…')
      await sleep(1_500)
      continue
    }
    if (status === 'expired') {
      throw new Error('二维码已过期，请重新运行 --login')
    }
    if (status === 'confirmed') {
      const credentials = source?.credentials ?? {}
      const botToken = source?.bot_token ?? credentials?.bot_token
      const botId = source?.ilink_bot_id ?? credentials?.ilink_bot_id ?? ''
      const ilinkUserId = source?.ilink_user_id ?? credentials?.ilink_user_id ?? ''
      const confirmedBaseUrl = source?.baseurl ?? source?.base_url ?? currentBaseUrl
      if (!botToken) {
        throw new Error('登录已确认但没有拿到 bot token')
      }
      await writeJsonAtomic(credentialsPath, {
        baseUrl: confirmedBaseUrl,
        botToken,
        botId,
        ilinkUserId,
        savedAt: new Date().toISOString()
      })
      console.log(`登录成功，凭据已保存到 ${credentialsPath}`)
      return
    }
    await sleep(1_500)
  }
  throw new Error('等待扫码超时，请重新运行 --login')
}

const main = async () => {
  await ensureDir(stateDir)
  await ensureDir(imageDir)

  if (flag('--login')) {
    await runLogin()
    return
  }

  const panelToken = randomBytes(32).toString('hex')
  await writeFile(tokenPath, `${panelToken}\n`, { mode: 0o600 })
  await chmod(tokenPath, 0o600).catch(() => undefined)
  console.log(`panel token: ${tokenPath}`)

  const state = await loadState()
  let credentials = await loadCredentials()
  let lastPollErrorKey = null
  let lastCredentialsMtime = 0
  const pollAbort = new AbortController()

  let persistChain = Promise.resolve()
  const persistState = () => {
    persistChain = persistChain
      .then(() => writeJsonAtomic(statePath, state))
      .catch((error) => console.error(`[wechat] 保存状态失败：${error?.message ?? 'unknown'}`))
    return persistChain
  }

  const noteDraftMessage = async ({ fromUserId, text, receivedAt, imageFileNames }) => {
    const conversationId = conversationIdFor(fromUserId)
    const conversation = (state.conversations[conversationId] ??= { fromUserId })
    conversation.fromUserId = fromUserId
    const senderName = conversation.senderName || fromUserId
    const message =
      imageFileNames.length > 0 ? { receivedAt, text, imageFileNames } : { receivedAt, text }
    let draft = state.drafts.find((candidate) => candidate.conversationId === conversationId)
    if (!draft) {
      draft = {
        id: `wx_${conversationId.slice(3)}_${state.seq++}`,
        conversationId,
        senderName,
        receivedAt,
        question: text,
        messages: [],
        draft: ''
      }
      state.drafts.push(draft)
    }
    draft.messages.push(message)
    draft.question = draft.messages.map((entry) => entry.text).join('\n')
    draft.receivedAt = draft.messages[0]?.receivedAt ?? receivedAt
    await persistState()
  }

  const saveInboundImage = async (conversationId, imageItem, index, receivedAtMs) => {
    try {
      const bytes = await downloadImage(imageItem)
      if (!bytes || bytes.length === 0) {
        return null
      }
      const ext = sniffImageExtension(bytes)
      const stamp = String(receivedAtMs).padStart(14, '0')
      const fileName = `${conversationId}-${stamp}-${index}.${ext}`
      await writeFile(join(imageDir, fileName), bytes, { mode: 0o600 })
      return fileName
    } catch {
      return null
    }
  }

  const handleIlinkMessage = async (message) => {
    if (!credentials) {
      return
    }
    const fromUserId = message?.from_user_id
    if (!fromUserId || typeof fromUserId !== 'string') {
      return
    }
    if (credentials.ilinkUserId && fromUserId === credentials.ilinkUserId) {
      return
    }
    const items = Array.isArray(message.item_list) ? message.item_list : []
    const text = textFromItems(items)
    const images = imageItemsFromMessage(items)
    const conversationId = conversationIdFor(fromUserId)
    const conversation = (state.conversations[conversationId] ??= { fromUserId })
    conversation.fromUserId = fromUserId
    if (message.context_token) {
      conversation.contextToken = message.context_token
    }
    const receivedAtMs = Number(message.create_time_ms) || Date.now()
    const receivedAt = new Date(receivedAtMs).toISOString()
    const imageFileNames = []
    for (let index = 0; index < images.length && index < 3; index++) {
      const saved = await saveInboundImage(
        conversationId,
        images[index].image_item,
        index + 1,
        receivedAtMs
      )
      if (saved) {
        imageFileNames.push(saved)
      }
    }
    const messageText = text || (images.length > 0 ? '[图片]' : '[非文本消息]')
    await noteDraftMessage({ fromUserId, text: messageText, receivedAt, imageFileNames })
  }

  const pollLoop = async () => {
    while (!pollAbort.signal.aborted) {
      try {
        const info = await stat(credentialsPath)
        if (info.mtimeMs !== lastCredentialsMtime) {
          lastCredentialsMtime = info.mtimeMs
          const reloaded = await loadCredentials()
          if (reloaded && reloaded.botToken !== credentials?.botToken) {
            credentials = reloaded
            console.log('检测到微信登录凭据，开始监听消息')
          }
        }
      } catch {
        // No saved credentials file; env credentials or waiting for --login.
      }
      if (!credentials) {
        await sleep(3_000, pollAbort.signal)
        continue
      }
      let rawText
      try {
        rawText = await ilinkPost({
          baseUrl: credentials.baseUrl,
          token: credentials.botToken,
          endpoint: 'ilink/bot/getupdates',
          payload: {
            get_updates_buf: state.cursor || '',
            base_info: { channel_version: CHANNEL_VERSION }
          },
          timeoutMs: GET_UPDATES_TIMEOUT_MS,
          signal: pollAbort.signal
        })
      } catch (error) {
        if (pollAbort.signal.aborted) {
          break
        }
        if (error?.name === 'AbortError') {
          continue
        }
        const key = `http:${error?.message ?? 'error'}`
        if (lastPollErrorKey !== key) {
          lastPollErrorKey = key
          console.error(`[wechat] 轮询失败：${error?.message ?? 'unknown'}`)
        }
        await sleep(POLL_ERROR_BACKOFF_MS, pollAbort.signal)
        continue
      }
      const body = parseIlinkBody(rawText)
      const errorCode = ilinkErrorCode(body)
      if (errorCode) {
        const key = `code:${errorCode}`
        if (lastPollErrorKey !== key) {
          lastPollErrorKey = key
          console.error(`[wechat] getupdates 返回错误码 ${errorCode}${ilinkErrorHint(errorCode)}`)
        }
        await sleep(
          errorCode === -14 ? POLL_EXPIRED_BACKOFF_MS : POLL_ERROR_BACKOFF_MS,
          pollAbort.signal
        )
        continue
      }
      lastPollErrorKey = null
      if (
        typeof body.get_updates_buf === 'string' &&
        body.get_updates_buf &&
        body.get_updates_buf !== state.cursor
      ) {
        state.cursor = body.get_updates_buf
        await persistState()
      }
      for (const message of Array.isArray(body.msgs) ? body.msgs : []) {
        await handleIlinkMessage(message).catch((error) => {
          console.error(`[wechat] 处理消息失败：${error?.message ?? 'unknown'}`)
        })
      }
    }
  }

  const sendWechatText = async (conversationId, text, contextToken) => {
    if (!credentials) {
      throw new Error('还没有扫码登录微信，请先运行 --login')
    }
    const conversation = state.conversations[conversationId]
    const toUserId = conversation?.fromUserId
    if (!toUserId) {
      throw new Error('找不到这个联系人的微信会话')
    }
    const pieces = chunkTextByBytes(text, MAX_REPLY_BYTES)
    for (const piece of pieces) {
      const payloadFor = (token) => ({
        msg: {
          from_user_id: '',
          to_user_id: toUserId,
          client_id: `orca-wechat-${randomBytes(8).toString('hex')}`,
          message_type: 2,
          message_state: 2,
          item_list: [{ type: 1, text_item: { text: piece } }],
          ...(token ? { context_token: token } : {})
        },
        base_info: { channel_version: CHANNEL_VERSION }
      })
      const attempt = async (token) => {
        const rawText = await ilinkPost({
          baseUrl: credentials.baseUrl,
          token: credentials.botToken,
          endpoint: 'ilink/bot/sendmessage',
          payload: payloadFor(token),
          timeoutMs: SEND_MESSAGE_TIMEOUT_MS
        })
        const body = parseIlinkBody(rawText)
        const code = ilinkErrorCode(body)
        if (code) {
          const error = new Error(`iLink sendmessage 失败：错误码 ${code}${ilinkErrorHint(code)}`)
          error.ilinkCode = code
          throw error
        }
      }
      try {
        await attempt(contextToken)
      } catch (error) {
        if (contextToken && error?.ilinkCode === -2) {
          await attempt(undefined)
        } else {
          throw error
        }
      }
    }
  }

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', `http://127.0.0.1:${port}`)
      if (!url.pathname.startsWith('/api/')) {
        return jsonResponse(response, 404, { error: 'not found' })
      }
      if (!panelTokenMatches(request.headers['x-panel-token'], panelToken)) {
        return jsonResponse(response, 401, { error: 'unauthorized' })
      }

      if (request.method === 'GET' && url.pathname === '/api/drafts') {
        const drafts = state.drafts.map((draft) => ({
          id: draft.id,
          conversationId: draft.conversationId,
          senderName: draft.senderName,
          receivedAt: draft.receivedAt,
          question: draft.question,
          messages: draft.messages,
          draft: draft.draft
        }))
        const pendingConversations = new Set(drafts.map((draft) => draft.conversationId))
        const sentRepliesByConversation = new Map()
        for (const reply of state.sentReplies) {
          if (!pendingConversations.has(reply.conversationId)) {
            continue
          }
          const list = sentRepliesByConversation.get(reply.conversationId) ?? []
          list.push(reply)
          sentRepliesByConversation.set(
            reply.conversationId,
            list.slice(-RECENT_SENT_REPLIES_PER_CONVERSATION)
          )
        }
        const sentReplies = [...sentRepliesByConversation.values()].flat()
        return jsonResponse(response, 200, {
          drafts,
          sentReplies,
          isSendToWecomEnabled: credentials !== null
        })
      }

      const draftMatch = url.pathname.match(/^\/api\/drafts\/([^/]+)\/(save|done|send)$/)
      if (draftMatch && request.method === 'POST') {
        const draftId = decodeURIComponent(draftMatch[1])
        const action = draftMatch[2]
        const body = await readRequestBody(request)
        const draftIndex = state.drafts.findIndex((draft) => draft.id === draftId)
        if (draftIndex === -1) {
          return jsonResponse(response, 404, { error: '草稿不存在或已处理' })
        }
        const draft = state.drafts[draftIndex]
        if (action === 'save') {
          if (typeof body.draft !== 'string') {
            return jsonResponse(response, 400, { error: '草稿内容不合法' })
          }
          draft.draft = body.draft
          await persistState()
          return jsonResponse(response, 200, { ok: true })
        }
        if (action === 'done') {
          state.drafts.splice(draftIndex, 1)
          await persistState()
          return jsonResponse(response, 200, { ok: true })
        }
        if (typeof body.draft !== 'string') {
          return jsonResponse(response, 400, { error: '草稿内容不合法' })
        }
        try {
          await sendWechatText(
            draft.conversationId,
            body.draft,
            state.conversations[draft.conversationId]?.contextToken
          )
        } catch (error) {
          return jsonResponse(response, 502, { error: error?.message ?? '发送失败' })
        }
        const sentAt = new Date().toISOString()
        state.sentReplies.push({
          id: `sr_${state.seq++}`,
          conversationId: draft.conversationId,
          senderName: draft.senderName,
          sentAt,
          messages: draft.messages,
          reply: body.draft
        })
        state.drafts.splice(draftIndex, 1)
        await persistState()
        return jsonResponse(response, 200, { ok: true })
      }

      const imageMatch = url.pathname.match(/^\/api\/images\/([^/]+)$/)
      if (imageMatch && request.method === 'GET') {
        const fileName = decodeURIComponent(imageMatch[1])
        if (!/^[A-Za-z0-9_]{1,80}-[0-9]{14}-[0-9]{1,3}\.(jpg|png|gif|webp)$/.test(fileName)) {
          return jsonResponse(response, 400, { error: '图片文件名不合法' })
        }
        let bytes
        try {
          bytes = await readFile(join(imageDir, fileName))
        } catch {
          return jsonResponse(response, 404, { error: '图片不存在' })
        }
        const ext = fileName.split('.').pop()
        const contentType =
          ext === 'png'
            ? 'image/png'
            : ext === 'gif'
              ? 'image/gif'
              : ext === 'webp'
                ? 'image/webp'
                : 'image/jpeg'
        response.writeHead(200, { 'Content-Type': contentType, 'Content-Length': bytes.length })
        response.end(bytes)
        return
      }

      return jsonResponse(response, 404, { error: 'not found' })
    } catch (error) {
      return jsonResponse(response, 400, { error: error?.message ?? 'bad request' })
    }
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  console.log(`wechat panel listener listening on http://127.0.0.1:${port}`)
  if (!credentials) {
    console.log(
      `还没有微信凭据：先运行 node ${process.argv[1]} --login 扫码，或把凭据写入 ${credentialsPath}`
    )
  } else {
    console.log('微信凭据已加载，开始监听消息')
  }
  void pollLoop()

  const shutdown = async () => {
    pollAbort.abort()
    await persistState().catch(() => undefined)
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 1_500).unref()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((error) => {
  console.error(error?.message ?? error)
  process.exit(1)
})
