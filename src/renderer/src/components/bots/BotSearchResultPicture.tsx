import React from 'react'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { botRefKey } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useBotWorkspaceActivityStatus } from './home-chat/use-bot-home-status'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  useBotAvatarBadgeSleeping,
  type BotAvatarBadgeState
} from './avatars/bot-avatar-status-badge'
import { useBotNow } from './needs-you/use-bot-now'
import { BotAvatar } from './avatars/BotAvatar'
import { BotGroupFaces } from './groups/BotGroupFaces'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { botGroupFaces } from '../../../../shared/bots/groups/bot-group-face-layout'
import { botGroupStatus } from '../../../../shared/bots/groups/bot-group-status'
import { botGroupMemberBots } from '../../../../shared/bots/groups/bot-group-roster'
import { foldBotStatus } from '../../../../shared/bots/sidebar/bot-row-status'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

export function BotResultPicture({
  bot,
  home,
  windowMarker = false
}: {
  bot: Bot
  home: FolderWorkspace
  windowMarker?: boolean
}): React.JSX.Element {
  const offline = useBotHostOffline(bot.hostId)
  const status = foldBotStatus(
    useBotWorkspaceActivityStatus(folderWorkspaceKey(home.id)),
    bot.paused
  )
  const badge: BotAvatarBadgeState = {
    status: offline || status === 'inactive' ? null : status,
    sleeping: useBotAvatarBadgeSleeping(folderWorkspaceKey(home.id), status, bot.hostId),
    unread: !windowMarker && !offline && home.isUnread
  }
  const running = !windowMarker && !offline && status === 'working'
  return (
    <span
      data-window-marker-avatar={windowMarker ? '' : undefined}
      className={cn(
        'relative mr-2 shrink-0',
        !windowMarker && (bot.paused || offline) && 'opacity-60'
      )}
    >
      {running ? (
        <BotResultWorkingFace bot={bot} badge={badge} />
      ) : (
        <>
          <BotAvatar
            bot={bot}
            className="size-8 rounded-md text-sm"
            style={botAvatarBadgeCutout(badge)}
          />
          <BotAvatarStatusBadge {...badge} />
        </>
      )}
    </span>
  )
}

// Mounted only for a running bot: markers and quiet results start no host reads.
function BotResultWorkingFace({
  bot,
  badge
}: {
  bot: Bot
  badge: BotAvatarBadgeState
}): React.JSX.Element {
  const working = Math.max(1, useBotNow(bot).working)
  const state = { ...badge, working }
  return (
    <>
      <BotAvatar
        bot={bot}
        className="size-8 rounded-md text-sm"
        style={botAvatarBadgeCutout(state)}
      />
      <BotAvatarStatusBadge {...state} />
    </>
  )
}

export function BotGroupResultPicture({
  group,
  home,
  bots
}: {
  group: BotGroup
  home: FolderWorkspace
  bots: readonly Bot[]
}): React.JSX.Element {
  const offline = useBotHostOffline(group.hostId)
  const status = useAppStoreKey('agentStatusByPaneKey', (statuses) =>
    botGroupStatus(group, statuses, Date.now())
  )
  const badge = {
    status: offline ? null : status,
    sleeping: false,
    unread: !offline && home.isUnread
  }
  return (
    <span className="relative mr-2 shrink-0">
      <span className="flex" style={botAvatarBadgeCutout(badge)}>
        <BotGroupFaces
          faces={botGroupFaces(botGroupMemberBots(group, bots), botRefKey)}
          className="size-8"
          slot={32}
        />
      </span>
      <BotAvatarStatusBadge {...badge} />
    </span>
  )
}
