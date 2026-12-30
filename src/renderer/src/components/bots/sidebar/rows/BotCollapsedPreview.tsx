import { useMemo, useState, useSyncExternalStore } from 'react'
import { useShallow } from '@/store/shallow'
import { toast } from 'sonner'
import { ContextMenu, ContextMenuTrigger } from '@/components/ui/context-menu'
import { HoverCardContent } from '@/components/ui/hover-card'
import { ActivityThreadHoverCardRoot } from '@/components/activity/thread-preview/activity-thread-hover-card-root'
import { openBotHomeTab } from '@/lib/bot-catalog'
import { readBotHostDown, type BotHostDown } from '@/lib/bot-host-views'
import {
  readBotHostState,
  readBotItemsNeedingOwner,
  readBotPairedServerAsk,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import {
  botPreviewFacts,
  botPreviewSignal,
  rankBotsForPreview,
  type BotPreviewSignal
} from '../../../../../../shared/bots/sidebar/bot-collapsed-preview'
import type { Bot } from '../../../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceHostIdentity } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { extractPinnedVirtualRange } from '@/lib/list-interaction/pinned-virtual-range'
import { structuredAgentSessionOwnerForTab } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { BotAvatar } from '../../avatars/BotAvatar'
import { BotCompletionMark, BotWorkingCountMark } from '../../avatars/bot-avatar-status-badge'
import { BotHoverDetails, useBotRowDetails } from './BotHoverDetails'
import { openBotHomePanelFromSidebar } from './BotRow'
import {
  botPreviewFaceClassName,
  botPreviewFaceRing,
  botPreviewLabel
} from '../../bot-collapsed-preview-face'
import { BotRowContextMenuContent } from './BotRowContextMenu'
import { botErrorMessage } from '../../core/bot-presentation'
import { botSidebarEntryKey } from '../../hosts/bot-sidebar-entry-keys'
import { BotSyncDialogHost } from '../../sync/BotSyncDialogHost'
import { BotPreviewEdge, BotPreviewWorkingRing } from './bot-preview-indicators'
import type { BotHomeWorkersEntry } from '../ordering/use-bot-sidebar-arrangement'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import {
  botPreviewFaceStart,
  PREVIEW_TRACK_HEIGHT,
  useBotPreviewScroll
} from './use-bot-preview-scroll'

const EMPTY_WORKER_STATUSES: readonly WorktreeStatus[] = []

const HOST_DOWN_MARKS = { offline: 'o', connecting: 'c', full: 'f' } as const

function botHostDownOfMark(mark: string | undefined): BotHostDown {
  return mark === 'o' ? 'offline' : mark === 'c' ? 'connecting' : mark === 'f' ? 'full' : null
}

export function useBotPreviewFacts(
  rows: { bot: Bot; home: FolderWorkspace }[],
  homeWorkersByHostIdentity: ReadonlyMap<string, BotHomeWorkersEntry>
) {
  // Per row: 'a' for a live, unpaused bot with Needs you items, 'p' for one whose paired server asks,
  // 'o'/'c'/'f' for an offline/connecting/full host. Only 'a' marks the folded faces; the others rank the list.
  const readHostMarks = (): string =>
    rows
      .map(({ bot }) => {
        const down = readBotHostDown(bot.hostId)
        if (down) {
          return HOST_DOWN_MARKS[down]
        }
        if (bot.paused || readBotHostState(bot.hostId) !== 'live') {
          return '-'
        }
        return (readBotItemsNeedingOwner(bot) ?? 0) > 0
          ? 'a'
          : readBotPairedServerAsk(bot)
            ? 'p'
            : '-'
      })
      .join('')
  const hostMarks = useSyncExternalStore(subscribeToBotChanges, readHostMarks, readHostMarks)
  return useMemo(
    () =>
      rows.map(({ bot, home }, index) => {
        const entry = homeWorkersByHostIdentity.get(getFolderWorkspaceHostIdentity(home))
        const mark = hostMarks[index]
        const facts = botPreviewFacts({
          own: entry?.own ?? 'inactive',
          workspaces: entry?.workerStatuses ?? EMPTY_WORKER_STATUSES,
          homeUnread: home.isUnread,
          paused: bot.paused
        })
        const attention = facts.attention || mark === 'a'
        // Agent Activity ranks what the row shows: a down host's cached marks rank as quiet.
        const hostDown = botHostDownOfMark(mark)
        const sortSignal: BotPreviewSignal = hostDown
          ? null
          : mark === 'p'
            ? 'attention'
            : botPreviewSignal({ ...facts, attention })
        return { ...facts, bot, home, attention, sortSignal, hostDown }
      }),
    [rows, homeWorkersByHostIdentity, hostMarks]
  )
}

type BotPreviewFact = ReturnType<typeof useBotPreviewFacts>[number]

export function BotCollapsedPreview({
  facts,
  pinned,
  onOpenBot,
  onRenameBot
}: {
  facts: BotPreviewFact[]
  /** Pinned rows in the open list's order; group chats among them have no face. */
  pinned?: readonly { id: string }[]
  onOpenBot: () => void
  onRenameBot: (entryKey: string) => void
}) {
  const t = useTranslate()
  const activeChat = useAppStore(
    useShallow((state) => {
      const tab = selectFrontTab(state)
      return tab?.contentType === 'agent-session'
        ? { workspaceId: tab.worktreeId, hostId: structuredAgentSessionOwnerForTab(state, tab) }
        : null
    })
  )
  const [openCardKey, setOpenCardKey] = useState<string | null>(null)
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null)
  const [syncingBotKey, setSyncingBotKey] = useState<string | null>(null)
  const [focusedFace, setFocusedFace] = useState<{ key: string; keyboard: boolean } | null>(null)
  const focusedKey = focusedFace?.key ?? null
  const syncingFact =
    syncingBotKey === null
      ? null
      : (facts.find((fact) => botSidebarEntryKey(fact.bot) === syncingBotKey) ?? null)
  const { ordered, indexByKey } = useMemo(() => {
    const factByKey = new Map(facts.map((fact) => [botSidebarEntryKey(fact.bot), fact]))
    const pinnedFacts = pinned?.flatMap(({ id }) => factByKey.get(id) ?? []) ?? []
    const ordered = rankBotsForPreview(facts, pinnedFacts).map((fact) => ({
      fact,
      key: botSidebarEntryKey(fact.bot),
      signal: botPreviewSignal(fact)
    }))
    const indexByKey = new Map(ordered.map(({ key }, index) => [key, index]))
    return { ordered, indexByKey }
  }, [facts, pinned])
  const currentIndex = useMemo(() => {
    if (!activeChat) {
      return undefined
    }
    const index = ordered.findIndex(
      ({ fact: { bot } }) =>
        activeChat.workspaceId === folderWorkspaceKey(bot.folderWorkspaceId) &&
        activeChat.hostId === bot.hostId
    )
    return index === -1 ? undefined : index
  }, [activeChat, ordered])
  const {
    previewRef,
    trackRef,
    trackWidth,
    totalWidth,
    overflow,
    before,
    after,
    firstVisible,
    endVisible,
    syncWindow,
    revealAvatar,
    pageBots
  } = useBotPreviewScroll(
    ordered.length,
    currentIndex === undefined
      ? undefined
      : { key: ordered[currentIndex]!.key, index: currentIndex }
  )
  const renderedIndexes =
    endVisible > firstVisible
      ? extractPinnedVirtualRange(
          {
            startIndex: firstVisible,
            endIndex: endVisible - 1,
            overscan: 1,
            count: ordered.length
          },
          [
            focusedKey === null ? undefined : indexByKey.get(focusedKey),
            openMenuKey === null ? undefined : indexByKey.get(openMenuKey)
          ]
        )
      : []
  if (openCardKey !== null && !indexByKey.has(openCardKey)) {
    setOpenCardKey(null)
  }
  if (openMenuKey !== null && !indexByKey.has(openMenuKey)) {
    setOpenMenuKey(null)
  }
  if (focusedKey !== null && !indexByKey.has(focusedKey)) {
    setFocusedFace(null)
  }
  const openChat = (bot: Bot): void => {
    setOpenCardKey(null)
    void openBotHomeTab(bot)
      .then((opened) => {
        if (opened) {
          onOpenBot()
        }
      })
      .catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const openHomePanel = (bot: Bot): void => {
    setOpenCardKey(null)
    openBotHomePanelFromSidebar(bot, onOpenBot)
  }
  const page = (direction: -1 | 1, keyboard: boolean): void => {
    if (pageBots(direction, keyboard) && keyboard) {
      previewRef.current?.parentElement
        ?.querySelector<HTMLButtonElement>('[data-sidebar-section-fold="bots"]')
        ?.focus({ preventScroll: true })
    }
  }
  return (
    <span
      ref={previewRef}
      className={cn(
        'pointer-events-none isolate flex min-w-0 flex-1 items-center pr-1 pl-0.5',
        overflow ? 'justify-start' : 'justify-center'
      )}
      data-bot-preview=""
    >
      <span
        className="relative min-w-0"
        style={{ width: trackWidth, height: PREVIEW_TRACK_HEIGHT }}
      >
        <BotPreviewEdge
          direction={-1}
          signals={ordered.slice(0, before).map(({ signal }) => signal)}
          onPage={page}
        />
        <span
          ref={trackRef}
          className="scrollbar-none relative block size-full overflow-x-auto"
          data-bot-preview-track=""
          onScroll={syncWindow}
        >
          <span className="relative block h-full" style={{ width: totalWidth }}>
            {renderedIndexes.map((index) => {
              const { fact, key, signal } = ordered[index]!
              const ring = botPreviewFaceRing(fact)
              const isCurrent = index === currentIndex
              const cardOpen = key === openCardKey && openMenuKey === null
              // Unread outranks working in the shared ranking, so read running from status.
              const running =
                !fact.hostDown && (fact.status === 'working' || fact.status === 'monitoring')
              const completion = fact.unread && !fact.hostDown && !running && signal !== 'attention'
              return (
                <ContextMenu
                  key={key}
                  onOpenChange={(open) => {
                    setOpenMenuKey(open ? key : (current) => (current === key ? null : current))
                    if (open) {
                      setOpenCardKey(null)
                    }
                  }}
                >
                  <ActivityThreadHoverCardRoot
                    open={cardOpen}
                    enabled={openMenuKey === null}
                    onOpenChange={(open) =>
                      setOpenCardKey(
                        open ? key : (currentKey) => (currentKey === key ? null : currentKey)
                      )
                    }
                    pointerOpenMode={openCardKey === null ? 'rest' : 'immediate'}
                    closeDelay={120}
                    trigger={
                      <ContextMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={botPreviewLabel(fact, t)}
                          aria-current={isCurrent || undefined}
                          className={botPreviewFaceClassName(fact, ring, isCurrent)}
                          style={{ left: botPreviewFaceStart(index) }}
                          onFocus={(event) => {
                            const keyboard = event.currentTarget.matches(':focus-visible')
                            setFocusedFace({ key, keyboard })
                            if (keyboard) {
                              revealAvatar(index)
                            }
                          }}
                          onBlur={() => setFocusedFace(null)}
                          onClick={() => openChat(fact.bot)}
                          onContextMenu={() => setOpenCardKey(null)}
                        >
                          <BotAvatar bot={fact.bot} className="size-5 rounded-full text-2xs" />
                          {running && signal !== 'attention' ? <BotPreviewWorkingRing /> : null}
                          {running && signal !== 'attention' && fact.working > 0 ? (
                            <BotWorkingCountMark
                              count={fact.working}
                              className="pointer-events-none absolute right-0 bottom-0 z-10 ring-2 ring-worktree-sidebar"
                            />
                          ) : null}
                          {completion ? (
                            <BotCompletionMark className="pointer-events-none absolute right-0 bottom-0 z-10 size-3 ring-2 ring-worktree-sidebar" />
                          ) : null}
                        </button>
                      </ContextMenuTrigger>
                    }
                  >
                    {cardOpen ? (
                      <HoverCardContent
                        side="top"
                        sideOffset={8}
                        collisionPadding={8}
                        variant="workspace-details"
                        motion="none"
                        className="max-h-(--radix-hover-card-content-available-height)"
                      >
                        <CollapsedBotHoverDetails
                          fact={fact}
                          showHostOnFocus={focusedFace?.key === key && focusedFace.keyboard}
                          onOpenHome={() => openHomePanel(fact.bot)}
                        />
                      </HoverCardContent>
                    ) : null}
                  </ActivityThreadHoverCardRoot>
                  <BotRowContextMenuContent
                    bot={fact.bot}
                    home={fact.home}
                    onRename={() => onRenameBot(key)}
                    onSync={fact.bot.hostId === 'local' ? () => setSyncingBotKey(key) : undefined}
                  />
                </ContextMenu>
              )
            })}
          </span>
        </span>
        <BotPreviewEdge
          direction={1}
          signals={ordered.slice(ordered.length - after).map(({ signal }) => signal)}
          onPage={page}
        />
      </span>
      {syncingFact && syncingFact.bot.hostId === 'local' ? (
        <BotSyncDialogHost bot={syncingFact.bot} onClose={() => setSyncingBotKey(null)} />
      ) : null}
    </span>
  )
}

function CollapsedBotHoverDetails({
  fact,
  showHostOnFocus,
  onOpenHome
}: {
  fact: BotPreviewFact
  showHostOnFocus: boolean
  onOpenHome: () => void
}) {
  const details = useBotRowDetails(fact.bot, fact.home)
  return (
    <BotHoverDetails
      bot={fact.bot}
      details={details}
      showHostOnFocus={showHostOnFocus}
      onOpenHome={onOpenHome}
    />
  )
}
