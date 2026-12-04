import { useState } from 'react'
import { Files, House, MessagesSquare, Plug } from 'lucide-react'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { ActiveRightSidebarTab } from '../../../../shared/ui-chrome/ui-chrome-types'
import type {
  WecomDraft,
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
  listResult
}: {
  list: WecomDraftList
  selectedConversationKey?: string | null
  listResult?: WecomDraftsResult<WecomDraftList>
}): void {
  const result = listResult ?? { ok: true, data: list }
  const succeed = async (): Promise<WecomDraftsResult<null>> => ({ ok: true, data: null })
  Reflect.set(window.api, 'wecomDrafts', {
    list: async () => result,
    save: succeed,
    done: succeed,
    send: succeed
  })
  useWecomDraftsStore.setState({
    drafts: list.drafts,
    sentReplies: list.sentReplies,
    isSendToWecomEnabled: list.isSendToWecomEnabled,
    hasLoaded: true,
    loadError: result.ok ? null : result.error,
    selectedConversationKey,
    editByDraftId: {},
    noteByDraftId: {},
    sendingDraftIds: {}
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
      list: PENDING,
      listResult: {
        ok: false,
        code: 'unreachable',
        error: '连不上本地企微监听服务，请确认它在运行'
      }
    }),
  render: () => <PanelFrame width={350} />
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
