import { getAgentStatusEpochNow } from '@/lib/agent-status/evidence/agent-status-epoch-clock'
import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { isBotHostDown, useBotHostDown } from '@/lib/bot-host-views'
import { readBotHostIds } from '@/lib/bot-catalog-snapshot'
import type { BotRef } from '@/lib/bot-hosts'
import { useBotUpNextUnseen } from '@/lib/bot-up-next-unseen'
import { useNow } from '@/lib/window-activity/use-now'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useBotWorkspaceActivityStatus } from './use-bot-home-status'
import { HighlightedText } from '@/components/worktree-jump/rows/worktree-jump-palette-row-content'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { botGroupStatus } from '../../../../shared/bots/bot-group-status'
import { foldBotStatus } from '../../../../shared/bots/bot-row-status'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { MatchRange } from '../../../../shared/palette-match/normalized-text'
import { botPurposeSnippet } from '../../../../shared/bots/bot-sidebar-search'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { BotAvatar } from './BotAvatar'
import { BotCompletedTag, BotCompletionMark, BotWorkingCountMark } from './bot-avatar-status-badge'
import { useBotNow } from './use-bot-now'
import { BotGroupTabIcon } from './BotGroupTabIcon'
import { selectBotGroupRowLine } from './bot-row-activity-line'
import { BotRowLineText, useBotRowLine } from './BotRowActivityLine'
import { UpNextIcon } from './BotUpNextCount'

/** Which bot servers are unreachable, as one string so a catalog rebuilds only when that changes. */
export function readOfflineHostKey(): string {
  return readBotHostIds().filter(isBotHostDown).join('\n')
}

/** A bot's palette line: offline, then waiting on you, then why it matched, then what it last did. */
export function BotPaletteLine({
  bot,
  home,
  purpose,
  purposeRanges,
  skipHostReads = false
}: {
  bot: Bot
  home: FolderWorkspace
  purpose: string
  /** Where the query matched the purpose; null when it didn't. */
  purposeRanges: readonly MatchRange[] | null
  skipHostReads?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { line, now, needsYou, status, working } = useBotRowLine(bot, home, undefined, {
    skipHostReads
  })
  // Says so while its server is down, as its sidebar row does.
  const down = useBotHostDown(bot.hostId)
  const offline = down !== null
  const completed = home.isUnread && !offline && status === 'active' && working === 0
  const matchedPurpose = purposeRanges !== null && purposeRanges.length > 0 && purpose !== ''
  // Read whenever the purpose matched, even when offline or waiting shows instead.
  const matchNote = matchedPurpose ? (
    <span className="sr-only"> {t('bots.palette.matchesPurpose', 'Matches purpose.')}</span>
  ) : null
  // Offline, then waiting on you, then why it matched, then what it last did.
  const waiting = needsYou || line?.kind === 'wait' || line?.kind === 'needYouElsewhere'
  if (matchedPurpose && !offline && !waiting) {
    const snippet = botPurposeSnippet(purpose, purposeRanges)
    return (
      <>
        <HighlightedText text={snippet.text} matchRanges={snippet.ranges} />
        {matchNote}
      </>
    )
  }
  if (!line && !offline) {
    return purpose ? (
      <>
        {purpose}
        {matchNote}
      </>
    ) : null
  }
  return (
    <span
      className={cn(
        'flex min-w-0 items-center gap-1.5',
        home.isUnread && !offline && 'text-foreground'
      )}
    >
      <span className="min-w-0 truncate">
        <BotRowLineText line={line} now={now} down={down} />
      </span>
      {matchNote}
      {completed ? <BotCompletedTag /> : null}
    </span>
  )
}

/** The sidebar's picture with its status on the corner; idle shows no mark. */
export function BotPaletteAvatar({
  bot,
  home,
  skipHostReads = false
}: {
  bot: Bot
  home: FolderWorkspace
  /** Set for another window's marker row, which starts no host reads. */
  skipHostReads?: boolean
}): React.JSX.Element {
  const down = useBotHostDown(bot.hostId)
  const status = foldBotStatus(
    useBotWorkspaceActivityStatus(folderWorkspaceKey(home.id)),
    bot.paused
  )
  const activeStatus = status === 'working' || status === 'permission' ? status : null
  return activeStatus === 'working' && down === null && !skipHostReads ? (
    <BotPaletteWorkingAvatar bot={bot}>
      <BotAvatar bot={bot} className="size-4 rounded text-[9px]" />
    </BotPaletteWorkingAvatar>
  ) : (
    <AvatarWithStatus status={activeStatus} unread={down === null && home.isUnread}>
      <BotAvatar bot={bot} className="size-4 rounded text-[9px]" />
    </AvatarWithStatus>
  )
}

// Mounted only for a running bot, so quiet palette rows start no host reads.
function BotPaletteWorkingAvatar({
  bot,
  children
}: {
  bot: Bot
  children: React.ReactNode
}): React.JSX.Element {
  const working = Math.max(1, useBotNow(bot).working)
  return (
    <AvatarWithStatus status="working" unread={false} working={working}>
      {children}
    </AvatarWithStatus>
  )
}

export function BotGroupPaletteAvatar({
  group,
  home,
  members
}: {
  group: BotGroup
  home: FolderWorkspace
  members: readonly Bot[]
}): React.JSX.Element {
  const down = useBotHostDown(group.hostId)
  const status = useAppStoreFields(['agentStatusByPaneKey', 'agentStatusEpoch'], (state) =>
    botGroupStatus(
      group,
      state.agentStatusByPaneKey,
      getAgentStatusEpochNow(state.agentStatusEpoch)
    )
  )
  return (
    <AvatarWithStatus
      status={status === 'working' || status === 'permission' ? status : null}
      unread={down === null && home.isUnread}
    >
      <BotGroupTabIcon members={members} />
    </AvatarWithStatus>
  )
}

function AvatarWithStatus({
  status,
  unread = false,
  working = 0,
  children
}: {
  status: 'working' | 'permission' | null
  unread?: boolean
  /** Works in progress; the working corner shows this count instead of a bare spinner. */
  working?: number
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const countShown = status === 'working' && working > 0
  return (
    <span className="relative flex">
      {children}
      {status ? (
        <span className="absolute -right-1 -bottom-1 flex rounded-full bg-popover p-px">
          {countShown ? (
            <BotWorkingCountMark count={working} />
          ) : (
            <StatusIndicator status={status} showTooltip={false} />
          )}
        </span>
      ) : unread ? (
        <span className="absolute -right-1 -bottom-1 flex rounded-full bg-popover p-px">
          <BotCompletionMark className="size-3.5" />
          <span className="sr-only">{t('bots.completed', 'Completed')}</span>
        </span>
      ) : null}
      {countShown ? (
        <span className="sr-only">
          {t('bots.panel.working', '{{count}} working', { count: working })}
        </span>
      ) : null}
    </span>
  )
}

/** The sidebar row's line, inline; a bot with no activity yet shows what it is for. */
export function BotGroupPaletteLine({
  group,
  home,
  members
}: {
  group: BotGroup
  home: FolderWorkspace
  members: readonly Bot[]
}): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(60_000)
  const line = selectBotGroupRowLine(group, members, t('bots.groups.you', 'You'))
  return (
    <span className={cn(home.isUnread && 'text-foreground')}>
      <BotRowLineText line={{ kind: 'activity', place: null, ...line }} now={now} />
    </span>
  )
}

export function BotPaletteUpNext({ bot }: { bot: BotRef }): React.JSX.Element | null {
  const t = useTranslate()
  const count = useBotUpNextUnseen(bot)
  if (count === 0) {
    return null
  }
  return (
    <span
      className="flex items-center gap-0.5 text-xs text-muted-foreground tabular-nums"
      aria-label={t('bots.palette.upNext', '{{count}} new suggestions', {
        count,
        defaultValue_one: '{{count}} new suggestion'
      })}
    >
      <UpNextIcon className="size-3" aria-hidden="true" />
      {count}
    </span>
  )
}
