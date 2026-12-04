import { MessageCircle } from 'lucide-react'
import type { ActivityBarItem } from '../right-sidebar/activity-bar/activity-bar-buttons'
import { WECOM_COPY } from './wecom-copy'

/** The bot page's WeCom tab; its badge counts the messages awaiting a reply. */
export function getWecomActivityItem({
  isBot,
  pendingMessageCount
}: {
  isBot: boolean
  pendingMessageCount: number
}): ActivityBarItem {
  return {
    id: 'bot-wecom',
    icon: MessageCircle,
    title: WECOM_COPY.tabName,
    shortcut: '',
    botPageOnly: true,
    labeledTab: isBot,
    ...(pendingMessageCount > 0
      ? { count: pendingMessageCount, countLabel: WECOM_COPY.pendingCount(pendingMessageCount) }
      : {})
  }
}
