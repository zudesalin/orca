import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { Bot } from '../../../../shared/bot-types'
import { foldBotStatus } from '../../../../shared/bots/sidebar/bot-row-status'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './avatars/BotAvatar'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping,
  type BotAvatarBadgeState
} from './avatars/bot-avatar-status-badge'
import { useBotWorkspaceActivityStatus } from './home-chat/use-bot-home-status'
import { useBotNow } from './needs-you/use-bot-now'

/** A bot's picture in a picker row, with the same corner badge its sidebar row carries. */
export function BotPickAvatar({
  bot,
  className
}: {
  bot: Bot
  className?: string
}): React.JSX.Element {
  const home = useAppStore((state) =>
    selectFolderWorkspaceOnHost(state, bot.folderWorkspaceId, bot.hostId)
  )
  const offline = useBotHostOffline(bot.hostId)
  const homeKey = folderWorkspaceKey(bot.folderWorkspaceId)
  const status = foldBotStatus(useBotWorkspaceActivityStatus(homeKey), bot.paused)
  const badge: BotAvatarBadgeState = {
    status: offline || status === 'inactive' ? null : status,
    sleeping: useBotAvatarBadgeSleeping(homeKey, status, bot.hostId),
    unread: !offline && (home?.isUnread ?? false)
  }
  const running = !offline && status === 'working'
  return (
    <span className="relative flex shrink-0">
      {running ? (
        <BotPickAvatarWorkingFace bot={bot} className={className} badge={badge} />
      ) : (
        <BotPickAvatarFace bot={bot} className={className} badge={badge} />
      )}
    </span>
  )
}

function BotPickAvatarFace({
  bot,
  className,
  badge
}: {
  bot: Bot
  className?: string
  badge: BotAvatarBadgeState
}): React.JSX.Element {
  return (
    <>
      <BotAvatar bot={bot} className={className} style={botAvatarBadgeCutout(badge)} />
      <BotAvatarStatusBadge {...badge} />
    </>
  )
}

// Mounted only while the bot runs, so other picker rows start no host reads.
function BotPickAvatarWorkingFace({
  bot,
  className,
  badge
}: {
  bot: Bot
  className?: string
  badge: BotAvatarBadgeState
}): React.JSX.Element {
  const working = Math.max(1, useBotNow(bot).working)
  return <BotPickAvatarFace bot={bot} className={className} badge={{ ...badge, working }} />
}
