import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Loader2, Minimize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  contextUsageRingReadout,
  type NativeChatContextUsageSummary
} from '#shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatAutoCompactControl } from './native-chat-auto-compact-control'
import type { NativeChatContextWindowControl } from './native-chat-context-window-control'
import { ContextAutoCompactSection } from './NativeChatContextAutoCompact'
import { ContextWindowSection } from './NativeChatContextWindow'
import type { NativeChatContextCompactionControl } from './native-chat-context-compaction'
import { ContextUsageCard, contextUsageSource } from './NativeChatContextUsageCard'

const RING_SIZE = 16
const RING_STROKE = 2
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
/** Long enough that a pointer crossing the ring toward dictation doesn't flash the card. */
const HOVER_OPEN_DELAY_MS = 150
/** Long enough for the pointer to cross the gap between the ring and the card. */
const HOVER_CLOSE_DELAY_MS = 100

/** Card open state where only mouse hover waits, to open and to close; any explicit change drops a pending hover. */
function useContextCardOpen(): {
  open: boolean
  setOpen: (next: boolean) => void
  setOpenAfterHover: (next: boolean) => void
} {
  const [open, setOpenState] = useState(false)
  const cancelPendingHover = useRef<(() => void) | null>(null)
  const dropPendingHover = useCallback((): void => {
    cancelPendingHover.current?.()
    cancelPendingHover.current = null
  }, [])
  useEffect(() => dropPendingHover, [dropPendingHover])
  const setOpen = useCallback(
    (next: boolean): void => {
      dropPendingHover()
      setOpenState(next)
    },
    [dropPendingHover]
  )
  const setOpenAfterHover = useCallback(
    (next: boolean): void => {
      dropPendingHover()
      // The card isn't mounted yet, so its own Escape handling can't cancel a pending open.
      const onKeyDown = (event: KeyboardEvent): void => {
        if (event.key === 'Escape') {
          dropPendingHover()
        }
      }
      const timer = setTimeout(
        () => setOpen(next),
        next ? HOVER_OPEN_DELAY_MS : HOVER_CLOSE_DELAY_MS
      )
      document.addEventListener('keydown', onKeyDown, true)
      cancelPendingHover.current = () => {
        clearTimeout(timer)
        document.removeEventListener('keydown', onKeyDown, true)
      }
    },
    [dropPendingHover, setOpen]
  )
  return { open, setOpen, setOpenAfterHover }
}

/** Keyed by the provider's stable row id; unknown or missing ids show the provider's name. */
/** The card opens without taking focus, so the ring's own scroll keys move it. */
function scrollCardByKey(
  event: React.KeyboardEvent<HTMLButtonElement>,
  scroller: HTMLDivElement | null
): void {
  if (!scroller || event.altKey || event.ctrlKey || event.metaKey) {
    return
  }
  const distances = new Map([
    ['ArrowDown', 40],
    ['ArrowUp', -40],
    ['PageDown', scroller.clientHeight],
    ['PageUp', -scroller.clientHeight],
    ['End', scroller.scrollHeight],
    ['Home', -scroller.scrollHeight]
  ])
  const distance = distances.get(event.key)
  if (distance !== undefined) {
    event.preventDefault()
    scroller.scrollTop += distance
  }
}

export type NativeChatContextUsageRingProps = {
  usage: NativeChatContextUsageSummary
  compaction: NativeChatContextCompactionControl
  autoCompact?: NativeChatAutoCompactControl
  contextWindow?: NativeChatContextWindowControl
}

/** Composer ring for context-window usage; hover, click, tap, or Enter shows the provider's breakdown. */
export function NativeChatContextUsageRing({
  usage,
  compaction,
  autoCompact,
  contextWindow
}: NativeChatContextUsageRingProps): React.JSX.Element {
  const t = useTranslate()
  const hintId = useId()
  const [autoCompactOpen, setAutoCompactOpen] = useState(false)
  const [contextWindowOpen, setContextWindowOpen] = useState(false)
  const { filled, critical, tokens } = contextUsageRingReadout(usage)
  const percent = String(Math.round(usage.percentage * 10) / 10)
  const usageText = tokens ? `${tokens.used}/${tokens.window} (${percent}%)` : `${percent}%`
  const autoCompactEditable = autoCompact?.state === 'ready' && autoCompact.readOnly !== true
  const contextWindowEditable = contextWindow?.state === 'ready' && contextWindow.readOnly !== true
  const toggleAutoCompactEditor = (): void => {
    setContextWindowOpen(false)
    setAutoCompactOpen((editing) => !editing)
  }
  const toggleContextWindowEditor = (): void => {
    setAutoCompactOpen(false)
    setContextWindowOpen((editing) => !editing)
  }
  const busy = compaction.pending === true || compaction.compacting === true
  const blocked =
    compaction.unavailableReason && compaction.unavailableReason.length > 0
      ? compaction.unavailableReason
      : null
  const compactDisabled = busy || blocked !== null
  const compactHint =
    blocked ??
    t(
      'components.native-chat.contextUsage.compactHint',
      'Summarize this conversation to free up context space. Double-click the ring to do this too.'
    )
  const source = contextUsageSource(usage, t)
  const label = tokens
    ? t(
        'components.native-chat.contextUsage.label',
        'Context {{used}} of {{window}} tokens, {{percent}}% used',
        { ...tokens, percent }
      )
    : t('components.native-chat.contextUsage.percentLabel', 'Context {{percent}}% used', {
        percent
      })
  const { open, setOpen, setOpenAfterHover } = useContextCardOpen()
  const cardScroller = useRef<HTMLDivElement>(null)

  const headerRight = autoCompact ? (
    <button
      type="button"
      data-native-chat-context-usage-line=""
      aria-expanded={autoCompactOpen}
      disabled={!autoCompactEditable}
      className="shrink-0 rounded-sm tabular-nums text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:text-muted-foreground"
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.preventDefault()
        if (autoCompactEditable) {
          toggleAutoCompactEditor()
        }
      }}
    >
      {usageText}
    </button>
  ) : (
    <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
      {tokens ? (
        <span className="text-xs text-muted-foreground">{`${tokens.used} / ${tokens.window}`}</span>
      ) : null}
      <span className={cn('font-semibold', critical && 'text-destructive')}>{percent}%</span>
    </span>
  )

  const controls =
    autoCompact || contextWindow ? (
      <>
        {autoCompact ? (
          <ContextAutoCompactSection
            control={autoCompact}
            open={autoCompactOpen}
            editable={autoCompactEditable}
            onToggle={toggleAutoCompactEditor}
          />
        ) : null}
        {contextWindow ? (
          <ContextWindowSection
            control={contextWindow}
            open={contextWindowOpen}
            editable={contextWindowEditable}
            onToggle={toggleContextWindowEditor}
          />
        ) : null}
      </>
    ) : undefined

  const footer = (
    <div className="shrink-0 border-t border-border px-4 py-3">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full"
        data-native-chat-context-compact={
          busy ? 'busy' : blocked !== null ? 'unavailable' : 'ready'
        }
        aria-describedby={busy ? undefined : hintId}
        aria-busy={busy || undefined}
        disabled={compactDisabled}
        // Keep the composer's caret in place, as the ring does when it opens the card.
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          event.preventDefault()
          compaction.onCompact()
        }}
      >
        {busy ? (
          <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
        ) : (
          <Minimize2 aria-hidden="true" className="size-3.5" />
        )}
        <span>
          {busy
            ? t('components.native-chat.status.compacting', 'Compacting context…')
            : t('components.native-chat.contextUsage.compact', 'Compact context')}
        </span>
      </Button>
      {busy ? null : (
        <p id={hintId} className="mt-1.5 text-2xs text-muted-foreground">
          {compactHint}
        </p>
      )}
    </div>
  )

  return (
    <div
      className="flex"
      // Only mouse hover drives delays; touch leaves before click, and portal entry must cancel pending close.
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse') {
          setOpenAfterHover(true)
        }
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') {
          setOpenAfterHover(false)
        }
      }}
      onContextMenu={() => setOpen(false)}
    >
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) {
            setAutoCompactOpen(false)
            setContextWindowOpen(false)
          }
        }}
      >
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={label}
            aria-description={source}
            aria-expanded={open}
            data-native-chat-context-usage={usage.percentage}
            data-native-chat-context-usage-estimated={usage.estimated ? 'true' : undefined}
            className={cn(
              'flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:size-11',
              critical && 'text-destructive'
            )}
            // A read-only readout: clicking it must not pull focus out of the composer.
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              // Open, never toggle: a hover already opened it, and a click must not close it.
              event.preventDefault()
              setOpen(true)
            }}
            onDoubleClick={(event) => {
              // The two clicks before this only open the card; compact once here.
              event.preventDefault()
              setOpen(true)
              if (!compactDisabled) {
                compaction.onCompact()
              }
            }}
            onKeyDown={(event) => scrollCardByKey(event, cardScroller.current)}
          >
            <svg
              width={RING_SIZE}
              height={RING_SIZE}
              viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}
              aria-hidden="true"
              className="-rotate-90"
            >
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                className="opacity-25"
              />
              <circle
                cx={RING_SIZE / 2}
                cy={RING_SIZE / 2}
                r={RING_RADIUS}
                fill="none"
                stroke="currentColor"
                strokeWidth={RING_STROKE}
                strokeLinecap="round"
                strokeDasharray={RING_CIRCUMFERENCE}
                strokeDashoffset={RING_CIRCUMFERENCE * (1 - filled / 100)}
              />
            </svg>
          </button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={8}
          wheelScroll
          className="@container flex max-h-[min(26rem,var(--radix-popover-content-available-height))] w-72 max-w-(--radix-popover-content-available-width) flex-col"
          onOpenAutoFocus={(event) => event.preventDefault()}
          // Closing on pointer leave or Escape would otherwise focus the ring and strand typing.
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <ContextUsageCard
            usage={usage}
            label={label}
            source={source}
            percent={percent}
            scrollerRef={cardScroller}
            headerRight={headerRight}
            controls={controls}
            footer={footer}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
