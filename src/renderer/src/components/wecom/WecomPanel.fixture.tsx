import { useState } from 'react'
import { Files, House, MessagesSquare, Plug } from 'lucide-react'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import type {
  WecomDraft,
  WecomDraftAiCatalog,
  WecomDraftAiSuggestArgs,
  WecomDraftAiSuggestion,
  WecomDraftList,
  WecomDraftsResult,
  WecomSentReply
} from '../../../../shared/wecom/wecom-drafts-contract'
import type { ActivityBarItem } from '../right-sidebar/activity-bar/activity-bar-buttons'
import { getTopActivityBarLayout } from '../right-sidebar/activity-bar/activity-bar-overflow'
import { RightSidebarTopActivityBar } from '../right-sidebar/activity-bar/right-sidebar-top-activity-bar'
import { useMeasuredWidth } from '../right-sidebar/layout/right-sidebar-measured-width'
import { RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING } from '../right-sidebar/layout/right-sidebar-titlebar-drag-regions'
import { getWecomActivityItem } from './wecom-activity-item'
import { defaultWecomReplyPresets } from './wecom-ai-settings'
import {
  DEFAULT_MODEL_REF,
  EMPTY_AI_CATALOG,
  SAMPLE_AI_CATALOG
} from './wecom-panel-fixture-catalog'
import { useWecomDraftsStore } from './wecom-drafts-store'
import WecomPanel from './WecomPanel'
import { WecomSentReplyCard } from './WecomSentReplyCard'

const SAMPLE_DRAFTS: WecomDraft[] = [
  {
    id: 'draft-1',
    conversationId: 'conversation-zhang',
    senderName: '张伟',
    receivedAt: '2026-12-03T09:12:00+08:00',
    question: '上周的对账单发我一份？\n最好是 Excel 的',
    messages: [
      { receivedAt: '2026-12-03T09:12:00+08:00', text: '上周的对账单发我一份？' },
      { receivedAt: '2026-12-03T09:13:00+08:00', text: '最好是 Excel 的' }
    ],
    draft: '好的，我整理后今天下班前发你。'
  },
  {
    id: 'draft-2',
    conversationId: 'conversation-zhang',
    senderName: '张伟',
    receivedAt: '2026-12-03T09:40:00+08:00',
    question: '另外发票抬头要改一下，\n新的抬头我稍后发你。',
    messages: [
      {
        receivedAt: '2026-12-03T09:40:00+08:00',
        text: '另外发票抬头要改一下，\n新的抬头我稍后发你。'
      }
    ],
    draft: '收到，等你发新抬头后我这边更新。'
  },
  {
    id: 'draft-3',
    conversationId: 'conversation-li',
    senderName: '李娜',
    receivedAt: '2026-12-03T08:05:00+08:00',
    question: '明天的评审会还开吗',
    messages: [{ receivedAt: '2026-12-03T08:05:00+08:00', text: '明天的评审会还开吗' }],
    draft: '照常开，下午三点，会议室不变。'
  }
]

function sampleImageDataUrl(width: number, height: number, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><linearGradient id="g" x2="1" y2="1"><stop offset="0" stop-color="#4f7cff"/><stop offset="1" stop-color="#f2a65a"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><text x="50%" y="50%" font-size="${Math.round(width / 12)}" fill="#fff" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const SAMPLE_IMAGE_DATA_URLS: Record<string, string> = {
  'conversation_wang-20261207101500-1.png': sampleImageDataUrl(1280, 720, '账单截图 1280×720'),
  'conversation_wang-20261207101500-2.png': sampleImageDataUrl(600, 1400, '长图')
}

const IMAGE_DRAFT: WecomDraft = {
  id: 'draft-4',
  conversationId: 'conversation_wang',
  senderName: '王芳',
  receivedAt: '2026-12-07T10:15:00+08:00',
  question: '[图片]\n[图片] 这个金额对吗\n[图片]',
  messages: [
    {
      receivedAt: '2026-12-07T10:15:00+08:00',
      text: '[图片]',
      imageFileNames: ['conversation_wang-20261207101500-1.png']
    },
    {
      receivedAt: '2026-12-07T10:15:20+08:00',
      text: '[图片] 这个金额对吗',
      imageFileNames: ['conversation_wang-20261207101500-2.png']
    },
    {
      receivedAt: '2026-12-07T10:15:40+08:00',
      text: '[图片]',
      imageFileNames: ['conversation_wang-20261201000000-1.png']
    }
  ],
  draft: '我核对一下，稍后回你。'
}

const SAMPLE_SENT_REPLIES: WecomSentReply[] = [
  {
    id: 'sent-1',
    conversationId: 'conversation-zhang',
    senderName: '张伟',
    sentAt: '2026-12-02T17:31:00+08:00',
    messages: [{ receivedAt: '2026-12-02T17:20:00+08:00', text: '合同盖章了吗' }],
    reply: '盖好了，明早快递寄出。'
  }
]

function seedWecomPanel({
  list,
  selectedConversationKey = null,
  listResult,
  aiCatalog = SAMPLE_AI_CATALOG,
  selectedAiModel = DEFAULT_MODEL_REF
}: {
  list: WecomDraftList
  selectedConversationKey?: string | null
  listResult?: WecomDraftsResult<WecomDraftList>
  aiCatalog?: WecomDraftAiCatalog
  selectedAiModel?: { agentId: string; modelId: string } | null
}): void {
  const result = listResult ?? { ok: true, data: list }
  const succeed = async (): Promise<WecomDraftsResult<null>> => ({ ok: true, data: null })
  Reflect.set(window.api, 'wecomDrafts', {
    list: async () => result,
    save: succeed,
    done: succeed,
    send: succeed,
    image: async ({ fileName }: { fileName: string }): Promise<WecomDraftsResult<string>> =>
      SAMPLE_IMAGE_DATA_URLS[fileName]
        ? { ok: true, data: SAMPLE_IMAGE_DATA_URLS[fileName] }
        : { ok: false, code: 'service-error', error: '取不到图片（404）' },
    aiCatalog: async (): Promise<WecomDraftsResult<WecomDraftAiCatalog>> => ({
      ok: true,
      data: aiCatalog
    }),
    suggest: async (
      args: WecomDraftAiSuggestArgs
    ): Promise<WecomDraftsResult<WecomDraftAiSuggestion>> => ({
      ok: true,
      data: {
        text: `已按「${args.presetName}」用 ${args.model} 生成：好的，我核对后回复你。`,
        agentId: args.agentId,
        agentLabel:
          aiCatalog.agents.find((agent) => agent.id === args.agentId)?.label ?? args.agentId,
        model: args.model,
        elapsedMs: 42
      }
    })
  })
  useWecomDraftsStore.setState({
    drafts: list.drafts,
    sentReplies: list.sentReplies,
    isSendToWecomEnabled: list.isSendToWecomEnabled,
    hasLoaded: true,
    loadError: result.ok ? null : result.error,
    loadErrorCode: result.ok ? null : result.code,
    isRefreshing: false,
    lastConnectedAt: result.ok ? Date.now() : null,
    isReconnecting: false,
    reconnectFailed: false,
    selectedConversationKey,
    editByDraftId: {},
    noteByDraftId: {},
    sendingDraftIds: {},
    suggestingDraftIds: {},
    draftImagesByDraftId: {},
    aiCatalog,
    aiCatalogError: null,
    isLoadingAiCatalog: false,
    replyPresets: defaultWecomReplyPresets(),
    selectedPresetId: 'default',
    selectedAiModel
  })
}

function PanelFrame({ width }: { width: number }): React.JSX.Element {
  return (
    <div className="flex h-[460px] flex-col border border-border" style={{ width }}>
      <WecomPanel />
    </div>
  )
}

const PENDING: WecomDraftList = {
  drafts: SAMPLE_DRAFTS,
  sentReplies: SAMPLE_SENT_REPLIES,
  isSendToWecomEnabled: true
}

export const narrowContacts = defineFixture({
  width: 350,
  setup: () => seedWecomPanel({ list: PENDING }),
  render: () => <PanelFrame width={350} />
})

export const narrowConversation = defineFixture({
  width: 350,
  setup: () => seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' }),
  render: () => <PanelFrame width={350} />
})

export const wideTwoColumns = defineFixture({
  width: 640,
  setup: () => seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' }),
  render: () => <PanelFrame width={640} />
})

export const narrowImages = defineFixture({
  width: 350,
  setup: () =>
    seedWecomPanel({
      list: { drafts: [IMAGE_DRAFT], sentReplies: [], isSendToWecomEnabled: true },
      selectedConversationKey: 'conversation_wang'
    }),
  render: () => <PanelFrame width={350} />
})

export const imageLightbox = defineFixture({
  width: 350,
  setup: () =>
    seedWecomPanel({
      list: { drafts: [IMAGE_DRAFT], sentReplies: [], isSendToWecomEnabled: true },
      selectedConversationKey: 'conversation_wang'
    }),
  render: () => <PanelFrame width={350} />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    frame.querySelector<HTMLButtonElement>('button[aria-label="查看大图"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function findButtonByText(frame: ParentNode, text: string): HTMLButtonElement | undefined {
  return Array.from(frame.querySelectorAll<HTMLButtonElement>('button')).find(
    (button) =>
      button.textContent?.includes(text) ||
      button.getAttribute('aria-label')?.includes(text) ||
      button.getAttribute('title')?.includes(text)
  )
}

export const presetManager = defineFixture({
  width: 640,
  setup: () => seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' }),
  render: () => <PanelFrame width={640} />,
  interact: async (frame) => {
    await wait(200)
    findButtonByText(frame, '管理预设')?.click()
    await wait(400)
  }
})

export const generatedSuggestion = defineFixture({
  width: 640,
  setup: () => seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' }),
  render: () => <PanelFrame width={640} />,
  interact: async (frame) => {
    await wait(200)
    findButtonByText(frame, 'AI 生成回复')?.click()
    await wait(500)
  }
})

export const modelMenu = defineFixture({
  width: 640,
  setup: () => seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' }),
  render: () => <PanelFrame width={640} />,
  interact: async (frame) => {
    await wait(200)
    const trigger = frame.querySelector<HTMLButtonElement>('button[aria-label="模型"]')
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    await wait(400)
  }
})

export const modelsUnavailable = defineFixture({
  width: 350,
  setup: () =>
    seedWecomPanel({
      list: PENDING,
      selectedConversationKey: 'conversation-zhang',
      aiCatalog: EMPTY_AI_CATALOG,
      selectedAiModel: null
    }),
  render: () => <PanelFrame width={350} />,
  interact: async () => {
    await wait(200)
  }
})

export const draftWithImageAttachment = defineFixture({
  width: 640,
  setup: () => {
    seedWecomPanel({ list: PENDING, selectedConversationKey: 'conversation-zhang' })
    useWecomDraftsStore.setState({
      draftImagesByDraftId: {
        'draft-1': [sampleImageDataUrl(640, 360, '待发送图片')]
      }
    })
  },
  render: () => <PanelFrame width={640} />
})

export const sentReply = defineFixture({
  width: 350,
  render: () => (
    <div className="bg-background p-3 text-foreground" style={{ width: 350 }}>
      <WecomSentReplyCard sentReply={SAMPLE_SENT_REPLIES[0]} />
    </div>
  )
})
export const sendNotEnabled = defineFixture({
  width: 640,
  setup: () =>
    seedWecomPanel({
      list: { drafts: SAMPLE_DRAFTS, sentReplies: [], isSendToWecomEnabled: false },
      selectedConversationKey: 'conversation-li'
    }),
  render: () => <PanelFrame width={640} />
})
export const noPendingDrafts = defineFixture({
  width: 350,
  setup: () =>
    seedWecomPanel({ list: { drafts: [], sentReplies: [], isSendToWecomEnabled: true } }),
  render: () => <PanelFrame width={350} />
})
export const serviceUnreachable = defineFixture({
  width: 350,
  setup: () =>
    seedWecomPanel({
      list: { drafts: [], sentReplies: [], isSendToWecomEnabled: false },
      listResult: {
        ok: false,
        code: 'unreachable',
        error: '连不上本地微信监听服务，请确认它在运行'
      }
    }),
  render: () => <PanelFrame width={350} />
})
export const serviceUnreachableWide = defineFixture({
  width: 640,
  setup: () =>
    seedWecomPanel({
      list: { drafts: [], sentReplies: [], isSendToWecomEnabled: false },
      listResult: {
        ok: false,
        code: 'token-unavailable',
        error: '读不到本地服务的口令文件，请确认微信监听服务已启动过'
      }
    }),
  render: () => <PanelFrame width={640} />
})
function BotPageTabs({ pendingMessageCount }: { pendingMessageCount: number }): React.JSX.Element {
  const items: ActivityBarItem[] = [
    { id: 'bot-activity', icon: House, title: 'Home', shortcut: '', labeledTab: true },
    { id: 'bot-connectors', icon: Plug, title: 'Connectors', shortcut: '', labeledTab: true },
    { id: 'bot-chats', icon: MessagesSquare, title: 'Chats', shortcut: '', labeledTab: true },
    getWecomActivityItem({ isBot: true, pendingMessageCount }),
    { id: 'explorer', icon: Files, title: 'Files', shortcut: '', labeledTab: true }
  ]
  const [activeTab, setActiveTab] = useState<ActiveRightSidebarTab>('bot-activity')
  const [stripWidth, setStripWidth] = useState<number | null>(null)
  const stripRef = useMeasuredWidth(setStripWidth)
  return (
    <div className="bg-sidebar text-foreground" style={{ width: 560 }}>
      <RightSidebarTopActivityBar
        hasDesktopWindowChrome={false}
        topActivityStripRef={stripRef}
        topActivityLayout={getTopActivityBarLayout(
          items,
          stripWidth,
          activeTab,
          RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING
        )}
        effectiveTab={activeTab}
        onSelectTab={setActiveTab}
        checksStatus={null}
        closeButton={
          <button type="button" className="sidebar-toggle mr-1" aria-label="Toggle right sidebar">
            <SidebarToggleIcon side="right" size={16} />
          </button>
        }
        activityBarPosition="top"
        onChangeActivityBarPosition={() => {}}
        arrangementItems={items}
      />
      <div className="h-6" />
    </div>
  )
}
export const tabBadge = defineFixture({
  width: 600,
  render: () => <BotPageTabs pendingMessageCount={4} />
})
