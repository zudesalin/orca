import { MessageCircle } from 'lucide-react'
import type { ActivityBarItem } from '../right-sidebar/activity-bar/activity-bar-buttons'
import { WECOM_COPY } from './wecom-copy'

/** The bot page's WeCom tab; its badge counts the drafts awaiting a reply. */
export function getWecomActivityItem({
  isBot,
  pendingDraftCount
}: {
  isBot: boolean
  pendingDraftCount: number
}): ActivityBarItem {
  return {
    id: 'bot-wecom',
    icon: MessageCircle,
    title: WECOM_COPY.tabName,
    shortcut: '',
    botPageOnly: true,
    labeledTab: isBot,
    ...(pendingDraftCount > 0
      ? { count: pendingDraftCount, countLabel: WECOM_COPY.pendingCount(pendingDraftCount) }
      : {})
  }
}
