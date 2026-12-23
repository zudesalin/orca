import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  WecomDraft,
  WecomDraftList,
  WecomDraftsResult
} from '../../../../shared/wecom/wecom-drafts-contract'
import {
  refreshWecomDrafts,
  reconnectWecomDrafts,
  sendWecomDraft,
  useWecomDraftsStore
} from './wecom-drafts-store'

type DraftListResult = WecomDraftsResult<WecomDraftList>

const DRAFT: WecomDraft = {
  id: 'draft-1',
  conversationId: 'conversation-zhang',
  senderName: '张伟',
  receivedAt: '2026-12-03T09:12:00+08:00',
  question: '对账单发我一份？',
  messages: [{ receivedAt: '2026-12-03T09:12:00+08:00', text: '对账单发我一份？' }],
  draft: '好的，稍后发你。'
}

const LIST: WecomDraftList = {
  drafts: [DRAFT],
  sentReplies: [],
  isSendToWecomEnabled: true
}

const UNREACHABLE: DraftListResult = {
  ok: false,
  code: 'unreachable',
  error: '连不上本地微信监听服务，请确认它在运行'
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((settle) => {
    resolve = settle
  })
  return { promise, resolve }
}

function stubList(list: () => Promise<DraftListResult>): ReturnType<typeof vi.fn> {
  const listMock = vi.fn(list)
  vi.stubGlobal('window', { api: { wecomDrafts: { list: listMock } } })
  return listMock
}

function resetStore(): void {
  useWecomDraftsStore.setState({
    drafts: [],
    sentReplies: [],
    isSendToWecomEnabled: false,
    hasLoaded: false,
    loadError: null,
    loadErrorCode: null,
    isRefreshing: false,
    lastConnectedAt: null,
    isReconnecting: false,
    reconnectFailed: false,
    selectedConversationKey: null,
    editByDraftId: {},
    noteByDraftId: {},
    sendingDraftIds: {},
    suggestingDraftIds: {},
    draftImagesByDraftId: {},
    aiCatalog: null,
    aiCatalogError: null,
    isLoadingAiCatalog: false
  })
}

afterEach(() => {
  vi.unstubAllGlobals()
  resetStore()
})

describe('wecom draft reconnect', () => {
  it('runs a manual reconnect while a poll is in flight and drops the older poll result', async () => {
    const poll = deferred<DraftListResult>()
    const manual = deferred<DraftListResult>()
    const listMock = vi.fn().mockReturnValueOnce(poll.promise).mockReturnValueOnce(manual.promise)
    vi.stubGlobal('window', { api: { wecomDrafts: { list: listMock } } })

    const polling = refreshWecomDrafts()
    expect(listMock).toHaveBeenCalledTimes(1)

    const reconnecting = reconnectWecomDrafts()
    const duplicateClick = reconnectWecomDrafts()
    expect(listMock).toHaveBeenCalledTimes(2)
    expect(useWecomDraftsStore.getState().isReconnecting).toBe(true)
    await duplicateClick
    expect(listMock).toHaveBeenCalledTimes(2)

    manual.resolve({ ok: true, data: LIST })
    await reconnecting
    expect(useWecomDraftsStore.getState()).toMatchObject({
      drafts: [DRAFT],
      hasLoaded: true,
      loadError: null,
      loadErrorCode: null,
      isRefreshing: false,
      isReconnecting: false,
      reconnectFailed: false
    })
    expect(useWecomDraftsStore.getState().lastConnectedAt).toEqual(expect.any(Number))

    const connectedAt = useWecomDraftsStore.getState().lastConnectedAt
    poll.resolve(UNREACHABLE)
    await polling
    expect(useWecomDraftsStore.getState()).toMatchObject({
      drafts: [DRAFT],
      loadError: null,
      loadErrorCode: null,
      isReconnecting: false,
      lastConnectedAt: connectedAt
    })
  })

  it('reports a failed manual reconnect without faking success, then recovers when the listener answers', async () => {
    let result: DraftListResult = UNREACHABLE
    const listMock = stubList(async () => result)
    useWecomDraftsStore.setState({
      hasLoaded: true,
      loadError: UNREACHABLE.ok ? null : UNREACHABLE.error,
      loadErrorCode: UNREACHABLE.ok ? null : UNREACHABLE.code,
      lastConnectedAt: 1700000000000
    })

    await reconnectWecomDrafts()
    expect(listMock).toHaveBeenCalledTimes(1)
    expect(useWecomDraftsStore.getState()).toMatchObject({
      drafts: [],
      loadError: UNREACHABLE.error,
      loadErrorCode: 'unreachable',
      reconnectFailed: true,
      isReconnecting: false,
      lastConnectedAt: 1700000000000
    })

    result = { ok: true, data: LIST }
    await refreshWecomDrafts()
    expect(useWecomDraftsStore.getState()).toMatchObject({
      drafts: [DRAFT],
      loadError: null,
      loadErrorCode: null,
      reconnectFailed: false,
      isReconnecting: false
    })
    expect(useWecomDraftsStore.getState().lastConnectedAt).toBeGreaterThan(1700000000000)
  })

  it('keeps the reconnect hint for automatic poll failures off', async () => {
    stubList(async () => UNREACHABLE)
    useWecomDraftsStore.setState({ hasLoaded: true })
    await refreshWecomDrafts()
    expect(useWecomDraftsStore.getState()).toMatchObject({
      loadError: UNREACHABLE.error,
      loadErrorCode: 'unreachable',
      reconnectFailed: false
    })
  })

  it('shows the listener error on the draft card when sending fails', async () => {
    const sendMock = vi.fn(async () => ({
      ok: false as const,
      code: 'service-error' as const,
      error: '草稿不存在或已处理'
    }))
    vi.stubGlobal('window', { api: { wecomDrafts: { send: sendMock } } })
    useWecomDraftsStore.setState({
      drafts: [DRAFT],
      isSendToWecomEnabled: true,
      hasLoaded: true
    })

    await sendWecomDraft(DRAFT.id)

    expect(sendMock).toHaveBeenCalledWith({ id: DRAFT.id, draft: DRAFT.draft })
    expect(useWecomDraftsStore.getState().drafts).toEqual([DRAFT])
    expect(useWecomDraftsStore.getState().sendingDraftIds).toEqual({})
    expect(useWecomDraftsStore.getState().noteByDraftId[DRAFT.id]).toEqual({
      tone: 'danger',
      text: '没有发出：草稿不存在或已处理'
    })
  })
})
