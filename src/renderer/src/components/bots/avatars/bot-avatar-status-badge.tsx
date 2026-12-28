// A bot picture's corner badge, drawn the same in both card styles: worktree cards size theirs per style.
import type React from 'react'
import { Check, Moon } from 'lucide-react'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { GaugeMaxIcon } from '@/components/icons/GaugeMaxIcon'
import { STATE_INDICATOR_TOOLTIP_DELAY_MS } from '@/components/agent/status/StateIndicatorTooltip'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { selectIsSleepingWorktree } from '@/lib/workspace/sleep/use-worktree-sleep-state'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeStatus } from '../../../../../shared/worktree/row-display/worktree-status-rollup'
import { joinSentences, sentenceStop } from '../../../../../shared/text/sentence-joining'
import type { UsageLimitStopBadgeTip } from '../core/BotUsageLimitMark'

// Drawn as 12px icons; every other status is an 8px dot.
const ICON_STATUSES = new Set<WorktreeStatus | null>([
  'monitoring',
  'permission',
  'unconfirmed',
  'working'
])
// The quiet statuses a sleeping home shows as a moon.
const QUIET_STATUSES = new Set<WorktreeStatus | null>(['active', 'done', 'inactive'])
// A real stop (. ! ? 。 …) or a colon, possibly inside closing quotes or brackets, spaced as French
// « … » is; a bare ")" is not one.
const ALREADY_STOPPED = /[\p{Sentence_Terminal}\u2026:\uFF1A][\s\p{Pe}\p{Pf}"']*$/u
const TRAILING_MARKS = /[\p{P}\p{S}]+$/u

export type BotAvatarBadgeState = {
  status: WorktreeStatus | null
  sleeping: boolean
  /** A finished result the user has not opened yet; shown as a blue dot while status is quiet. */
  unread?: boolean
  /** Works still in progress; shown as an amber count disc at the corner while it runs. */
  working?: number
  /** Stopped on a usage limit while quiet: a solid amber gauge badge, with this as its tooltip. */
  stopTip?: UsageLimitStopBadgeTip | null
}

/** The amber disc that names how many of the bot's works are still in progress. */
export function BotWorkingCountMark({
  count,
  className = ''
}: {
  count: number
  className?: string
}): React.JSX.Element {
  return (
    <span
      data-bot-working-count={count}
      aria-hidden
      className={`flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-agent-working px-1 text-3xs leading-none font-semibold text-black tabular-nums ${className}`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}

/** The green check that marks a finished bot result the user has not opened yet. */
export function BotCompletionMark({
  className = 'size-3.5'
}: {
  className?: string
} = {}): React.JSX.Element {
  return (
    <span
      data-bot-completion-mark=""
      aria-hidden
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-status-success text-background ${className}`}
    >
      <Check className="size-[64%]" strokeWidth={3.5} />
    </span>
  )
}

/** The visible "Completed" pill beside a bot's line while its finished result is still unviewed. */
export function BotCompletedTag({
  className = ''
}: {
  className?: string
} = {}): React.JSX.Element {
  const t = useTranslate()
  return (
    <span
      data-bot-completed-tag=""
      className={`inline-flex shrink-0 items-center gap-0.5 rounded-full border border-status-success-border bg-status-success-background px-1.5 py-0.5 text-3xs leading-none font-medium text-status-success ${className}`}
    >
      <Check className="size-2.5 shrink-0" strokeWidth={3} aria-hidden />
      {t('bots.completed', 'Completed')}
    </span>
  )
}

// Why: screen readers get the tip's two lines as two sentences, stopped in the title's language
// (。 after CJK text, "." otherwise), so a pack title like "Usage limit (5h)" still ends before the time.
function usageLimitStopLabel({ title: rawTitle, detail }: UsageLimitStopBadgeTip): string {
  const title = rawTitle.trim()
  const stop =
    title === '' || ALREADY_STOPPED.test(title)
      ? ''
      : sentenceStop(title.replace(TRAILING_MARKS, ''))
  return joinSentences([`${title}${stop}`, detail])
}

/** Whether the home sleeps while its status is quiet, so its badge is the moon. */
export function useBotAvatarBadgeSleeping(
  workspaceId: string,
  status: WorktreeStatus | null,
  hostId?: ExecutionHostId | null,
  windowMarkerKey?: string | null
): boolean {
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedElsewhere =
    Boolean(windowMarkerKey) ||
    (hostId !== undefined && !isWorkspaceOwnedByThisWindow(workspaceId, hostId, ownershipSnapshot))
  return useAppStore(
    (s) => !ownedElsewhere && QUIET_STATUSES.has(status) && selectIsSleepingWorktree(s, workspaceId)
  )
}

// A count disc belongs to work still running; a stopped or failed state keeps the corner.
const WORKING_COUNT_STATUSES = new Set<WorktreeStatus | null>([
  null,
  'active',
  'working',
  'monitoring'
])

function avatarWorkingCount(state: BotAvatarBadgeState): number {
  const { status, working = 0 } = state
  return working > 0 && WORKING_COUNT_STATUSES.has(status) ? working : 0
}

function isCompletionUnread(state: BotAvatarBadgeState): boolean {
  return (
    Boolean(state.unread) &&
    avatarWorkingCount(state) === 0 &&
    (state.status === null || QUIET_STATUSES.has(state.status))
  )
}

function hasAvatarStatusBadge(state: BotAvatarBadgeState): boolean {
  const { status, sleeping, stopTip } = state
  return (
    Boolean(stopTip) ||
    avatarWorkingCount(state) > 0 ||
    (status !== null && (sleeping || (status !== 'active' && status !== 'done'))) ||
    isCompletionUnread(state)
  )
}

/** A 2px gap around the badge, cut from the picture so the row's own background (hover and
 *  selection included) shows through instead of a painted disc. */
export function botAvatarBadgeCutout(state: BotAvatarBadgeState): React.CSSProperties | undefined {
  const { status, sleeping, stopTip = null } = state
  if (!hasAvatarStatusBadge(state)) {
    return undefined
  }
  // The usage-limit badge, working count disc and completion check are 14-16px; status icons are
  // 12px and dots 8px.
  const radius =
    stopTip || avatarWorkingCount(state) > 0 || isCompletionUnread(state)
      ? 10
      : ICON_STATUSES.has(status) ||
          (sleeping && QUIET_STATUSES.has(status) && !isCompletionUnread(state))
        ? 8
        : 6
  return {
    maskImage: `radial-gradient(circle at calc(100% - 3px) calc(100% - 3px), transparent ${radius}px, #000 ${radius + 0.5}px)`,
    // A stopped bot's picture fades so the amber badge carries the row.
    ...(stopTip ? { opacity: 0.4 } : {})
  }
}

/** The badge, centred 3px in from the picture's bottom-right corner; pair it with the cutout. */
export function BotAvatarStatusBadge(
  state: BotAvatarBadgeState & {
    /** Set on the status's words, for a control that names them. */
    labelId?: string
  }
): React.JSX.Element | null {
  const { status, sleeping, stopTip = null, labelId } = state
  const t = useTranslate()
  const anchor = 'absolute right-[3px] bottom-[3px] flex size-0 items-center justify-center'
  if (stopTip) {
    const label = usageLimitStopLabel(stopTip)
    return (
      <span data-worktree-card-status-slot="" className={anchor}>
        <Tooltip delayDuration={STATE_INDICATOR_TOOLTIP_DELAY_MS}>
          <TooltipTrigger asChild>
            {/* Focusable so keyboard users reach the tip; the row's Enter still opens the bot. */}
            <span
              role="img"
              tabIndex={0}
              aria-label={label}
              className="flex size-4 shrink-0 items-center justify-center rounded-full bg-status-warning text-black outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <GaugeMaxIcon className="size-[11px]" strokeWidth={2.5} />
            </span>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} collisionPadding={8} className="max-w-[210px]">
            <div className="font-semibold">{stopTip.title}</div>
            <div className="text-background/70">{stopTip.detail}</div>
          </TooltipContent>
        </Tooltip>
      </span>
    )
  }
  if (!hasAvatarStatusBadge(state)) {
    return null
  }
  const working = avatarWorkingCount(state)
  const completion = working === 0 && isCompletionUnread(state)
  const label =
    working > 0
      ? t('bots.panel.working', '{{count}} working', { count: working })
      : completion
        ? t('bots.completed', 'Completed')
        : status === null
          ? ''
          : status === 'inactive'
            ? t('bots.row.paused', 'Paused')
            : getWorktreeStatusLabel(status) || status
  const glyph =
    working > 0 ? (
      <BotWorkingCountMark count={working} />
    ) : completion ? (
      <BotCompletionMark className="size-3.5" />
    ) : sleeping && status !== null && QUIET_STATUSES.has(status) ? (
      <Moon className="size-3 text-muted-foreground" />
    ) : status === 'working' ? (
      <AgentWorkingSpinner size={10} />
    ) : status === null ? null : (
      <StatusIndicator status={status} showTooltip={false} />
    )
  return (
    <span data-worktree-card-status-slot="" className={anchor}>
      <span className="flex shrink-0 items-center justify-center" aria-hidden>
        {glyph}
      </span>
      <span id={labelId} className="sr-only">
        {label}
      </span>
    </span>
  )
}
