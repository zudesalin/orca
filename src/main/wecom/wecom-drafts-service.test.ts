import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { WECOM_SEND_MAX_IMAGE_BYTES } from '../../shared/wecom/wecom-drafts-contract'
import { createWecomDraftsService, type WecomDraftsService } from './wecom-drafts-service'

const PANEL_TOKEN = 'secret-panel-token'
// Fixed modification times keep "newest token" ordering independent of the clock.
const TOKEN_MODIFIED_AT = new Date('2026-12-01T00:00:00Z')
const STALE_TOKEN_MODIFIED_AT = new Date('2026-11-01T00:00:00Z')
const FRESH_TOKEN_MODIFIED_AT = new Date('2027-01-01T00:00:00Z')

type ReceivedRequest = { method: string; url: string; token: string; body: string }
type CannedResponse = {
  status: number
  body: string
  delayMs?: number
  headers?: Record<string, string>
}

let server: Server
let botsDirectory: string
let serviceBaseUrl: string
let receivedRequests: ReceivedRequest[]
let cannedResponse: CannedResponse

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => resolve(body))
  })
}

function serviceWith(overrides: { botsDirectory?: string; serviceBaseUrl?: string } = {}) {
  return createWecomDraftsService({
    serviceBaseUrl,
    botsDirectory,
    defaultTimeoutMs: 200,
    sendTimeoutMs: 200,
    ...overrides
  })
}

async function writePanelToken(botName: string, token: string, modifiedAt: Date): Promise<void> {
  const listenerDirectory = join(botsDirectory, botName, 'wecom-listener')
  await mkdir(listenerDirectory, { recursive: true })
  const tokenFilePath = join(listenerDirectory, 'panel-token.txt')
  await writeFile(tokenFilePath, `${token}\n`)
  await utimes(tokenFilePath, modifiedAt, modifiedAt)
}

beforeEach(async () => {
  receivedRequests = []
  cannedResponse = { status: 200, body: '{}' }
  botsDirectory = await mkdtemp(join(tmpdir(), 'wecom-drafts-'))
  // A bot directory not named "ai": installs elsewhere pick their own name.
  await writePanelToken('support-bot', PANEL_TOKEN, TOKEN_MODIFIED_AT)
  server = createServer(async (request, response) => {
    receivedRequests.push({
      method: request.method ?? '',
      url: request.url ?? '',
      token: String(request.headers['x-panel-token'] ?? ''),
      body: await readBody(request)
    })
    const { status, body, delayMs = 0, headers = {} } = cannedResponse
    setTimeout(() => response.writeHead(status, headers).end(body), delayMs)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (typeof address !== 'object' || address === null) {
    throw new Error('test server did not bind a TCP port')
  }
  serviceBaseUrl = `http://127.0.0.1:${address.port}`
})

afterEach(async () => {
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  await rm(botsDirectory, { recursive: true, force: true })
})

describe('wecom drafts service', () => {
  it('lists drafts with their messages, sends the token header and keeps the token out of the result', async () => {
    cannedResponse = {
      status: 200,
      body: JSON.stringify({
        isSendToWecomEnabled: true,
        sentReplies: [
          {
            id: 'sent-1',
            conversationId: 'conversation-1',
            senderName: '张三',
            sentAt: '2026-12-03T18:00:00+08:00',
            messages: [{ receivedAt: '2026-12-03T17:50:00+08:00', text: '周报呢' }],
            reply: '马上发'
          },
          { conversationId: 'dropped: no id' }
        ],
        drafts: [
          {
            id: 'draft-1',
            conversationId: 'conversation-1',
            senderName: '张三',
            receivedAt: '2026-12-04T10:00:00+08:00',
            question: '在吗\n有空吗',
            messages: [
              { receivedAt: '2026-12-04T10:00:00+08:00', text: '在吗' },
              { receivedAt: '2026-12-04T10:01:00+08:00', text: '有空吗' },
              { text: 'dropped: no time' }
            ],
            draft: '在的'
          },
          {
            id: 'draft-before-messages',
            receivedAt: '2026-12-04T09:00:00+08:00',
            question: '早',
            draft: '早上好'
          },
          { id: '../escape', question: 'dropped' }
        ]
      })
    }

    const result = await serviceWith().listDrafts()

    expect(receivedRequests).toEqual([
      { method: 'GET', url: '/api/drafts', token: PANEL_TOKEN, body: '' }
    ])
    expect(result).toEqual({
      ok: true,
      data: {
        isSendToWecomEnabled: true,
        sentReplies: [
          {
            id: 'sent-1',
            conversationId: 'conversation-1',
            senderName: '张三',
            sentAt: '2026-12-03T18:00:00+08:00',
            messages: [{ receivedAt: '2026-12-03T17:50:00+08:00', text: '周报呢' }],
            reply: '马上发'
          }
        ],
        drafts: [
          {
            id: 'draft-1',
            conversationId: 'conversation-1',
            senderName: '张三',
            receivedAt: '2026-12-04T10:00:00+08:00',
            question: '在吗\n有空吗',
            messages: [
              { receivedAt: '2026-12-04T10:00:00+08:00', text: '在吗' },
              { receivedAt: '2026-12-04T10:01:00+08:00', text: '有空吗' }
            ],
            draft: '在的'
          },
          {
            id: 'draft-before-messages',
            conversationId: '',
            senderName: '',
            receivedAt: '2026-12-04T09:00:00+08:00',
            question: '早',
            // Written before messages were recorded one by one: reads as a single message.
            messages: [{ receivedAt: '2026-12-04T09:00:00+08:00', text: '早' }],
            draft: '早上好'
          }
        ]
      }
    })
    expect(JSON.stringify(result)).not.toContain(PANEL_TOKEN)
  })

  it('refuses any draft id that could leave its path segment, without calling the service', async () => {
    const service = serviceWith()
    const unsafeDraftIds = ['', '.', '..', 'a/b', 'a b', 'a?b', 'a%2Fb', 'x'.repeat(121), 7, null]
    const actions: (keyof Pick<WecomDraftsService, 'saveDraft' | 'markDraftDone' | 'sendDraft'>)[] =
      ['saveDraft', 'markDraftDone', 'sendDraft']

    for (const id of unsafeDraftIds) {
      for (const action of actions) {
        const result = await service[action]({ id, draft: 'text' })
        expect(result).toMatchObject({ ok: false, code: 'invalid-input' })
      }
    }
    expect(receivedRequests).toEqual([])
  })

  it('posts each action to its own route with the draft text only where one is sent', async () => {
    const service = serviceWith()

    await service.saveDraft({ id: 'draft_1.a-b', draft: '改过的' })
    await service.sendDraft({ id: 'draft_1.a-b', draft: '发出的' })
    await service.markDraftDone({ id: 'draft_1.a-b' })

    expect(receivedRequests).toEqual([
      {
        method: 'POST',
        url: '/api/drafts/draft_1.a-b/save',
        token: PANEL_TOKEN,
        body: JSON.stringify({ draft: '改过的' })
      },
      {
        method: 'POST',
        url: '/api/drafts/draft_1.a-b/send',
        token: PANEL_TOKEN,
        body: JSON.stringify({ draft: '发出的' })
      },
      { method: 'POST', url: '/api/drafts/draft_1.a-b/done', token: PANEL_TOKEN, body: '{}' }
    ])
    expect(await service.saveDraft({ id: 'draft-1' })).toMatchObject({ code: 'invalid-input' })
  })

  it('fetches only well-formed image file names and hands back a data URL of an image type', async () => {
    const service = serviceWith()
    const unsafeFileNames = [
      '../panel-token.txt',
      '..%2Fpanel-token.txt',
      'a/b-20261207101500-1.png',
      'a-20261207101500-1.svg',
      'a-20261207101500-1.png\n',
      'a-2026120710150-1.png',
      null
    ]
    for (const fileName of unsafeFileNames) {
      expect(await service.fetchImage({ fileName })).toMatchObject({
        ok: false,
        code: 'invalid-input'
      })
    }
    expect(receivedRequests).toEqual([])

    cannedResponse = { status: 200, body: 'PNGBYTES', headers: { 'Content-Type': 'image/png' } }
    expect(await service.fetchImage({ fileName: '1688-20261207101500-1.png' })).toEqual({
      ok: true,
      data: `data:image/png;base64,${Buffer.from('PNGBYTES').toString('base64')}`
    })
    expect(receivedRequests).toEqual([
      { method: 'GET', url: '/api/images/1688-20261207101500-1.png', token: PANEL_TOKEN, body: '' }
    ])

    cannedResponse = { status: 200, body: '<html>', headers: { 'Content-Type': 'text/html' } }
    expect(await service.fetchImage({ fileName: '1688-20261207101500-1.png' })).toMatchObject({
      ok: false,
      code: 'service-error'
    })
  })

  it("passes on the service's own reason for a refused send", async () => {
    cannedResponse = { status: 409, body: JSON.stringify({ error: '企微窗口没有打开' }) }

    expect(await serviceWith().sendDraft({ id: 'draft-1', draft: 'text' })).toEqual({
      ok: false,
      code: 'service-error',
      error: '企微窗口没有打开'
    })
  })

  it('validates outbound images and empty sends before posting, then forwards images with the text', async () => {
    const service = serviceWith()
    const pngDataUrl = `data:image/png;base64,${Buffer.from('PNG').toString('base64')}`
    const oversized = `data:image/png;base64,${'A'.repeat(Math.ceil(((WECOM_SEND_MAX_IMAGE_BYTES + 1) * 4) / 3))}`

    expect(
      await service.sendDraft({
        id: 'draft-1',
        draft: 'x',
        imageDataUrls: [pngDataUrl, pngDataUrl, pngDataUrl, pngDataUrl, pngDataUrl]
      })
    ).toEqual({ ok: false, code: 'invalid-input', error: '一次最多发送 4 张图片' })
    for (const imageDataUrls of [
      'not-a-list',
      ['data:image/svg+xml;base64,PHN2Zz4='],
      ['data:image/png;base64,'],
      ['data:image/png,raw'],
      [123]
    ]) {
      expect(await service.sendDraft({ id: 'draft-1', draft: 'x', imageDataUrls })).toEqual({
        ok: false,
        code: 'invalid-input',
        error: '图片内容不合法（仅支持 PNG/JPEG/GIF/WebP）'
      })
    }
    expect(
      await service.sendDraft({ id: 'draft-1', draft: 'x', imageDataUrls: [oversized] })
    ).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '单张图片不能超过 8MB'
    })
    expect(await service.sendDraft({ id: 'draft-1', draft: '  ' })).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '草稿内容为空，请先填写回复或添加图片'
    })
    expect(receivedRequests).toEqual([])

    cannedResponse = { status: 200, body: '{}' }
    expect(
      await service.sendDraft({ id: 'draft-1', draft: '文字', imageDataUrls: [pngDataUrl] })
    ).toEqual({ ok: true, data: null })
    expect(
      await service.sendDraft({ id: 'draft-1', draft: '', imageDataUrls: [pngDataUrl, pngDataUrl] })
    ).toEqual({ ok: true, data: null })
    expect(receivedRequests).toEqual([
      {
        method: 'POST',
        url: '/api/drafts/draft-1/send',
        token: PANEL_TOKEN,
        body: JSON.stringify({ draft: '文字', imageDataUrls: [pngDataUrl] })
      },
      {
        method: 'POST',
        url: '/api/drafts/draft-1/send',
        token: PANEL_TOKEN,
        body: JSON.stringify({ draft: '', imageDataUrls: [pngDataUrl, pngDataUrl] })
      }
    ])
  })

  it('tells a timeout, a stopped service and a missing token apart', async () => {
    cannedResponse = { status: 200, body: '{}', delayMs: 1000 }
    expect(await serviceWith().sendDraft({ id: 'draft-1', draft: 'text' })).toMatchObject({
      ok: false,
      code: 'timeout'
    })

    expect(await serviceWith({ serviceBaseUrl: 'http://127.0.0.1:1' }).listDrafts()).toMatchObject({
      ok: false,
      code: 'unreachable'
    })

    const requestCountBefore = receivedRequests.length
    expect(
      await serviceWith({ botsDirectory: join(botsDirectory, 'absent') }).listDrafts()
    ).toMatchObject({ ok: false, code: 'token-unavailable' })
    expect(receivedRequests.length).toBe(requestCountBefore)
  })

  it('uses the newest panel token among several bots, rechecking on every call', async () => {
    const service = serviceWith()
    await writePanelToken('old-bot', 'stale-token', STALE_TOKEN_MODIFIED_AT)
    await service.listDrafts()
    await writePanelToken('new-bot', 'fresh-token', FRESH_TOKEN_MODIFIED_AT)
    await service.listDrafts()

    expect(receivedRequests.map((request) => request.token)).toEqual([PANEL_TOKEN, 'fresh-token'])
  })
})
