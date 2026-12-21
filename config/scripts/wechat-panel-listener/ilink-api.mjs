// iLink Bot API helpers shared by the personal WeChat panel listener.
import { createDecipheriv, createHash, randomBytes } from 'node:crypto'

const ILINK_APP_ID = 'bot'
export const CHANNEL_VERSION = '2.1.7'
export const DEFAULT_ILINK_BASE_URL = 'https://ilinkai.weixin.qq.com'
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
export const MAX_REPLY_BYTES = 1500

const buildClientVersion = (version) => {
  const [major = 0, minor = 0, patch = 0] = version
    .split('.')
    .map((part) => Number.parseInt(part, 10))
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)
}

const commonHeaders = () => ({
  'iLink-App-Id': ILINK_APP_ID,
  'iLink-App-ClientVersion': String(buildClientVersion(CHANNEL_VERSION))
})

const randomWechatUin = () =>
  Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64')

const postHeaders = (token) => {
  const headers = {
    'Content-Type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': randomWechatUin(),
    ...commonHeaders()
  }
  if (token.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`
  }
  return headers
}

const ensureTrailingSlash = (url) => (url.endsWith('/') ? url : `${url}/`)

export const ilinkPost = async ({ baseUrl, token, endpoint, payload, timeoutMs, signal }) => {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await fetch(new URL(endpoint, ensureTrailingSlash(baseUrl)).toString(), {
      method: 'POST',
      headers: postHeaders(token),
      body: JSON.stringify(payload),
      signal: controller.signal
    })
    const rawText = await response.text()
    if (!response.ok) {
      throw new Error(`iLink ${endpoint} HTTP ${response.status}`)
    }
    return rawText
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export const ilinkGetJson = async ({ baseUrl, endpoint, timeoutMs }) => {
  const response = await fetch(new URL(endpoint, ensureTrailingSlash(baseUrl)).toString(), {
    method: 'GET',
    headers: commonHeaders(),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!response.ok) {
    throw new Error(`iLink ${endpoint} HTTP ${response.status}`)
  }
  return response.json()
}

export const parseIlinkBody = (rawText) => {
  try {
    const body = JSON.parse(rawText)
    return body && typeof body === 'object' ? body : {}
  } catch {
    return {}
  }
}

export const ilinkErrorCode = (body) => {
  const ret = typeof body.ret === 'number' && body.ret !== 0 ? body.ret : 0
  const errcode = typeof body.errcode === 'number' && body.errcode !== 0 ? body.errcode : 0
  return errcode || ret
}

export const ilinkErrorHint = (code) => {
  if (code === -14) {
    return '（微信会话已失效，请重新运行 --login 扫码登录）'
  }
  if (code === -2) {
    return '（微信会话凭据已过期：在微信里给机器人发一条消息，再重新发送）'
  }
  return ''
}

export const textFromItems = (items) => {
  const parts = []
  for (const item of Array.isArray(items) ? items : []) {
    if (item?.text_item?.text) {
      parts.push(String(item.text_item.text))
    } else if (item?.voice_item?.text) {
      parts.push(String(item.voice_item.text))
    }
  }
  return parts.join('\n').trim()
}

export const imageItemsFromMessage = (items) =>
  (Array.isArray(items) ? items : []).filter((item) => item?.type === 2 && item?.image_item)

export const sniffImageExtension = (bytes) => {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png'
  }
  if (bytes.length >= 6 && bytes.subarray(0, 3).toString('ascii') === 'GIF') {
    return 'gif'
  }
  if (
    bytes.length >= 12 &&
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp'
  }
  return 'jpg'
}

const parseAesKey = (aesKey) => {
  if (/^[0-9a-fA-F]{32}$/.test(aesKey)) {
    return Buffer.from(aesKey, 'hex')
  }
  const decoded = Buffer.from(aesKey, 'base64')
  if (decoded.length === 16) {
    return decoded
  }
  const ascii = decoded.toString('ascii')
  if (/^[0-9a-fA-F]{32}$/.test(ascii)) {
    return Buffer.from(ascii, 'hex')
  }
  return null
}

const decryptAesEcb = (ciphertext, key) => {
  const decipher = createDecipheriv('aes-128-ecb', key, null)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()])
}

export const downloadImage = async (imageItem) => {
  const media = imageItem.media ?? {}
  const url = media.full_url ?? imageItem.url ?? null
  if (!url) {
    return null
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
  if (!response.ok) {
    return null
  }
  const encrypted = Buffer.from(await response.arrayBuffer())
  if (encrypted.length > MAX_IMAGE_BYTES + 16) {
    return null
  }
  const aesKey = imageItem.aeskey ?? media.aes_key
  const key = aesKey ? parseAesKey(String(aesKey)) : null
  const bytes = key ? decryptAesEcb(encrypted, key) : encrypted
  return bytes
}

export const chunkTextByBytes = (text, maxBytes) => {
  const chunks = []
  let current = ''
  let currentBytes = 0
  for (const char of text) {
    const charBytes = Buffer.byteLength(char, 'utf8')
    if (current && currentBytes + charBytes > maxBytes) {
      chunks.push(current)
      current = ''
      currentBytes = 0
    }
    current += char
    currentBytes += charBytes
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

export const conversationIdFor = (fromUserId) =>
  `wx_${createHash('sha1').update(fromUserId).digest('hex').slice(0, 16)}`
