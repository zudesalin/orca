import { useAppStore } from '../../store/index'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type {
  WecomDraftList,
  WecomDraftsResult
} from '../../../../shared/wecom/wecom-drafts-contract'
import { useWecomDraftsStore } from './wecom-drafts-store'
import WecomPanel from './WecomPanel'

const PENDING: WecomDraftList = {
  drafts: [
    {
      id: 'draft-1',
      conversationId: 'conversation-zhang',
      senderName: '张伟',
      receivedAt: '2026-12-03T09:12:00+08:00',
      question: '上周的对账单发我一份？',
      messages: [{ receivedAt: '2026-12-03T09:12:00+08:00', text: '上周的对账单发我一份？' }],
      draft: '好的，我整理后今天下班前发你。'
    },
    {
      id: 'draft-2',
      conversationId: 'conversation-li',
      senderName: '李娜',
      receivedAt: '2026-12-03T08:05:00+08:00',
      question: '明天的评审会还开吗',
      messages: [{ receivedAt: '2026-12-03T08:05:00+08:00', text: '明天的评审会还开吗' }],
      draft: '照常开，下午三点，会议室不变。'
    }
  ],
  sentReplies: [],
  isSendToWecomEnabled: true
}

const UNREACHABLE: WecomDraftsResult<WecomDraftList> = {
  ok: false,
  code: 'unreachable',
  error: '连不上本地微信监听服务，请确认它在运行'
}

function setChinesePanelLocale(): void {
  useAppStore.setState((state) =>
    state.settings ? { settings: { ...state.settings, uiLanguage: 'zh' } } : {}
  )
}

function seedPanel({
  list,
  listResponses,
  lastConnectedAt = null
}: {
  list: WecomDraftList
  listResponses?: WecomDraftsResult<WecomDraftList>[]
  lastConnectedAt?: number | null
}): void {
  const responses: WecomDraftsResult<WecomDraftList>[] = listResponses
    ? [...listResponses]
    : [{ ok: true, data: list }]
  const first = responses[0]
  const succeed = async (): Promise<WecomDraftsResult<null>> => ({ ok: true, data: null })
  Reflect.set(window.api, 'wecomDrafts', {
    list: async () => (responses.length > 1 ? responses.shift()! : responses[0]),
    save: succeed,
    done: succeed,
    send: succeed,
    image: async () => ({ ok: false, code: 'service-error', error: 'fixture' }),
    aiCatalog: async () => ({
      ok: true,
      data: { agents: [], defaultAgentId: null, defaultModelId: null }
    }),
    suggest: async () => ({ ok: false, code: 'ai-unavailable', error: 'fixture' })
  })
  useWecomDraftsStore.setState({
    drafts: first.ok ? first.data.drafts : [],
    sentReplies: first.ok ? first.data.sentReplies : [],
    isSendToWecomEnabled: first.ok ? first.data.isSendToWecomEnabled : false,
    hasLoaded: true,
    loadError: first.ok ? null : first.error,
    loadErrorCode: first.ok ? null : first.code,
    isRefreshing: false,
    lastConnectedAt,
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

function PanelFrame(): React.JSX.Element {
  return (
    <div className="flex h-[460px] flex-col border border-border" style={{ width: 350 }}>
      <WecomPanel />
    </div>
  )
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function findReconnectButton(frame: ParentNode): HTMLButtonElement | undefined {
  return Array.from(frame.querySelectorAll<HTMLButtonElement>('button')).find((button) =>
    button.textContent?.includes('重连')
  )
}

async function waitFor(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (check()) {
      return
    }
    await wait(50)
  }
  throw new Error('reconnect fixture condition not met')
}

function setupNotConnected(listResponses?: WecomDraftsResult<WecomDraftList>[]): void {
  setChinesePanelLocale()
  seedPanel({
    list: PENDING,
    listResponses: listResponses ?? [UNREACHABLE, UNREACHABLE]
  })
}

async function waitForReconnectButton(
  frame: ParentNode,
  timeoutMs = 5000
): Promise<HTMLButtonElement> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    const button = findReconnectButton(frame)
    if (button) {
      return button
    }
    await wait(50)
  }
  throw new Error('reconnect button not found')
}

export const notConnected = defineFixture({
  width: 350,
  setup: () => setupNotConnected(),
  render: () => <PanelFrame />,
  interact: async (frame) => {
    await waitForReconnectButton(frame)
  }
})

export const reconnectFailed = defineFixture({
  width: 350,
  setup: () => {
    setChinesePanelLocale()
    seedPanel({
      list: PENDING,
      listResponses: [UNREACHABLE, UNREACHABLE],
      lastConnectedAt: new Date(2026, 11, 22, 6, 30).getTime()
    })
  },
  render: () => <PanelFrame />,
  interact: async (frame) => {
    ;(await waitForReconnectButton(frame)).click()
    await waitFor(() => frame.querySelector('[role="status"]') !== null)
  }
})

export const reconnectSucceeds = defineFixture({
  width: 350,
  setup: () => setupNotConnected([UNREACHABLE, { ok: true, data: PENDING }]),
  render: () => <PanelFrame />,
  interact: async (frame) => {
    ;(await waitForReconnectButton(frame)).click()
    await waitFor(() => frame.textContent?.includes('张伟') === true)
  }
})

export const staleDraftsReconnectFailed = defineFixture({
  width: 640,
  setup: () => {
    setChinesePanelLocale()
    seedPanel({
      list: PENDING,
      listResponses: [UNREACHABLE],
      lastConnectedAt: new Date(2026, 11, 22, 6, 30).getTime()
    })
    useWecomDraftsStore.setState({
      drafts: PENDING.drafts,
      sentReplies: PENDING.sentReplies,
      isSendToWecomEnabled: PENDING.isSendToWecomEnabled,
      loadError: UNREACHABLE.error,
      loadErrorCode: UNREACHABLE.code,
      hasLoaded: true
    })
  },
  render: () => (
    <div className="flex h-[460px] flex-col border border-border" style={{ width: 640 }}>
      <WecomPanel />
    </div>
  ),
  interact: async (frame) => {
    ;(await waitForReconnectButton(frame)).click()
    await waitFor(() => frame.textContent?.includes('未检测到本地微信监听') === true)
  }
})
