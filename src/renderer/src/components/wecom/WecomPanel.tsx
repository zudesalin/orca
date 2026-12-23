// The bot page's WeCom tab: private chats listed by person, each opening its messages and drafted replies.
// Two columns from 560px of panel width; below that the list and the conversation take turns.
import { useEffect, useMemo, useRef } from 'react'
import { ChevronLeft, RefreshCw, Unplug } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  countWecomPendingMessages,
  formatWecomContactTime,
  formatWecomMessageTime,
  groupWecomConversations,
  type WecomConversation
} from './wecom-conversations'
import { WECOM_COPY } from './wecom-copy'
import { WecomDraftCard } from './WecomDraftCard'
import { WecomSentReplyCard } from './WecomSentReplyCard'
import { loadWecomAiCatalog } from './wecom-draft-ai-actions'
import { useWecomDraftsPolling } from './wecom-drafts-polling'
import {
  reconnectWecomDrafts,
  selectWecomConversation,
  useWecomDraftsStore
} from './wecom-drafts-store'

const PANE_HEAD = 'flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-3 py-2'
const PLACEHOLDER = 'px-4 py-12 text-center text-xs text-muted-foreground'
const STATUS_PILL =
  'ml-auto shrink-0 rounded-full border border-status-warning-border bg-status-warning-background px-1.5 py-0.5 text-2xs leading-4 text-status-warning-text'

function WecomContactRow({
  conversation,
  isSelected
}: {
  conversation: WecomConversation
  isSelected: boolean
}): React.JSX.Element {
  const pendingReplyCount = conversation.pendingMessageCount
  return (
    <button
      type="button"
      aria-label={WECOM_COPY.contactSummary(conversation.senderName, pendingReplyCount)}
      aria-current={isSelected ? 'true' : undefined}
      className={cn(
        'flex w-full items-center gap-2.5 border-b border-border px-3 py-2.5 text-left outline-none hover:bg-accent/50 focus-visible:bg-accent/50',
        isSelected && 'bg-accent'
      )}
      onClick={() => selectWecomConversation(conversation.conversationKey)}
    >
      <span className="relative flex size-9 shrink-0 items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground">
        {[...conversation.senderName][0] ?? '?'}
        <span className="absolute -top-1.5 -right-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-3xs leading-none font-semibold text-white tabular-nums">
          {pendingReplyCount > 99 ? '99+' : pendingReplyCount}
        </span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-xs font-semibold">
            {conversation.senderName}
          </span>
          <span className="shrink-0 text-2xs text-muted-foreground">
            {formatWecomContactTime(conversation.latestMessage.receivedAt)}
          </span>
        </span>
        <span className="block truncate text-2xs text-muted-foreground">
          {conversation.latestMessage.text.replace(/\s+/g, ' ')}
        </span>
      </span>
    </button>
  )
}

function isConnectionFailureCode(code: string | null): boolean {
  return code === 'token-unavailable' || code === 'unreachable' || code === 'timeout'
}

function ReconnectButton({
  t,
  isReconnecting,
  variant = 'outline',
  size = 'xs',
  className
}: {
  t: Translate
  isReconnecting: boolean
  variant?: 'default' | 'outline'
  size?: 'xs' | 'sm'
  className?: string
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      className={className}
      disabled={isReconnecting}
      aria-busy={isReconnecting}
      onClick={() => void reconnectWecomDrafts()}
    >
      <RefreshCw className={isReconnecting ? 'animate-spin' : undefined} />
      {isReconnecting
        ? t('wecom.reconnecting', 'Reconnecting…')
        : t('wecom.reconnect', 'Reconnect')}
    </Button>
  )
}

function WecomPanelStatus({
  heading,
  body,
  reason,
  isReconnecting,
  reconnectHint,
  lastConnectedLabel
}: {
  heading: string
  body: string
  reason: string | null
  isReconnecting: boolean
  reconnectHint: string | null
  lastConnectedLabel: string | null
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-5 py-8 text-center">
      <Unplug className="size-8 text-muted-foreground" aria-hidden />
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">{heading}</h2>
        <p className="max-w-xs text-xs leading-5 text-muted-foreground">{body}</p>
        {reason === null ? null : (
          <p className="max-w-xs text-2xs leading-4 text-muted-foreground">{reason}</p>
        )}
        {reconnectHint === null ? null : (
          <p className="max-w-xs text-xs leading-5 text-destructive" role="status">
            {reconnectHint}
          </p>
        )}
        {lastConnectedLabel === null ? null : (
          <p className="text-2xs leading-4 text-muted-foreground">{lastConnectedLabel}</p>
        )}
      </div>
      <ReconnectButton
        t={t}
        isReconnecting={isReconnecting}
        variant="default"
        size="sm"
        className="mt-1"
      />
    </div>
  )
}

export default function WecomPanel(): React.JSX.Element {
  useWecomDraftsPolling(true)
  const t = useTranslate()
  useEffect(() => {
    void loadWecomAiCatalog()
  }, [])
  const drafts = useWecomDraftsStore((state) => state.drafts)
  const hasLoaded = useWecomDraftsStore((state) => state.hasLoaded)
  const loadError = useWecomDraftsStore((state) => state.loadError)
  const loadErrorCode = useWecomDraftsStore((state) => state.loadErrorCode)
  const lastConnectedAt = useWecomDraftsStore((state) => state.lastConnectedAt)
  const isReconnecting = useWecomDraftsStore((state) => state.isReconnecting)
  const reconnectFailed = useWecomDraftsStore((state) => state.reconnectFailed)
  const selectedConversationKey = useWecomDraftsStore((state) => state.selectedConversationKey)
  const sentReplies = useWecomDraftsStore((state) => state.sentReplies)
  const reconnectHint =
    reconnectFailed && isConnectionFailureCode(loadErrorCode)
      ? t(
          'wecom.reconnectFailed',
          'No local WeChat listener detected. Check that the listener script is running and WeChat is signed in.'
        )
      : null
  const lastConnectedLabel =
    lastConnectedAt === null
      ? null
      : t('wecom.lastConnected', 'Last connected: {{time}}', {
          time: formatWecomMessageTime(new Date(lastConnectedAt).toISOString())
        })
  const conversations = useMemo(
    () => groupWecomConversations(drafts, sentReplies),
    [drafts, sentReplies]
  )
  const pendingMessageCount = countWecomPendingMessages(drafts)
  const selectedConversation =
    conversations.find(
      (conversation) => conversation.conversationKey === selectedConversationKey
    ) ?? null

  useEffect(() => {
    // A cleared conversation must not reopen by itself when that person writes again.
    if (selectedConversationKey !== null && selectedConversation === null && hasLoaded) {
      selectWecomConversation(null)
    }
  }, [hasLoaded, selectedConversation, selectedConversationKey])

  const pendingDraftsRef = useRef<HTMLDivElement>(null)
  const openConversationKey = selectedConversation?.conversationKey ?? null
  useEffect(() => {
    // Past replies sit above: opening a conversation starts at what still needs an answer.
    if (openConversationKey !== null) {
      pendingDraftsRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [openConversationKey])

  // The listener either is not installed on this machine or not running: say so instead of an empty list.
  // Drafts already shown stay usable; the banner above them reports the dropped connection.
  const isNotConnected =
    conversations.length === 0 &&
    (loadErrorCode === 'token-unavailable' ||
      loadErrorCode === 'unreachable' ||
      loadErrorCode === 'timeout')
  if (isNotConnected) {
    return (
      <div className="@container flex min-h-0 flex-1 flex-col bg-background text-foreground">
        <div className={PANE_HEAD}>
          <span className="truncate text-sm font-semibold">{WECOM_COPY.tabName}</span>
          <span className={STATUS_PILL}>{WECOM_COPY.notConnectedStatus}</span>
        </div>
        <WecomPanelStatus
          heading={WECOM_COPY.notConnectedHeading}
          body={WECOM_COPY.notConnectedBody}
          reason={loadError}
          isReconnecting={isReconnecting}
          reconnectHint={reconnectHint}
          lastConnectedLabel={lastConnectedLabel}
        />
      </div>
    )
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col bg-background text-foreground">
      {loadError ? (
        <div
          role="alert"
          className="shrink-0 space-y-1 border-b border-border px-3 py-1.5 text-2xs"
        >
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-destructive">
              {WECOM_COPY.loadFailed(loadError)}
            </span>
            <ReconnectButton t={t} isReconnecting={isReconnecting} variant="outline" size="xs" />
          </div>
          {reconnectHint === null ? null : <p className="text-destructive">{reconnectHint}</p>}
          {lastConnectedLabel === null ? null : (
            <p className="text-muted-foreground">{lastConnectedLabel}</p>
          )}
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <section
          aria-label={WECOM_COPY.tabName}
          className={cn(
            'min-h-0 min-w-0 flex-1 flex-col @[560px]:flex @[560px]:w-60 @[560px]:flex-none @[560px]:border-r @[560px]:border-border',
            selectedConversation ? 'hidden' : 'flex'
          )}
        >
          <div className={PANE_HEAD}>
            <span className="truncate text-sm font-semibold">{WECOM_COPY.tabName}</span>
            {pendingMessageCount > 0 ? (
              <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
                {WECOM_COPY.pendingCount(pendingMessageCount)}
              </span>
            ) : null}
            <ReconnectButton
              t={t}
              isReconnecting={isReconnecting}
              variant="outline"
              size="xs"
              className={pendingMessageCount > 0 ? undefined : 'ml-auto'}
            />
          </div>
          {conversations.length > 0 ? (
            <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto">
              {conversations.map((conversation) => (
                <WecomContactRow
                  key={conversation.conversationKey}
                  conversation={conversation}
                  isSelected={conversation === selectedConversation}
                />
              ))}
            </div>
          ) : (
            <div className={PLACEHOLDER}>
              {hasLoaded ? WECOM_COPY.noPendingDrafts : WECOM_COPY.connecting}
            </div>
          )}
        </section>
        <section
          aria-label={selectedConversation?.senderName}
          className={cn(
            'min-h-0 min-w-0 flex-1 flex-col @[560px]:flex',
            selectedConversation ? 'flex' : 'hidden'
          )}
        >
          {selectedConversation ? (
            <>
              <div className={PANE_HEAD}>
                <Button
                  size="xs"
                  variant="outline"
                  className="@[560px]:hidden"
                  onClick={() => selectWecomConversation(null)}
                >
                  <ChevronLeft />
                  {WECOM_COPY.backToContacts}
                </Button>
                <span className="truncate text-sm font-semibold">
                  {selectedConversation.senderName}
                </span>
              </div>
              <div className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto p-3">
                {selectedConversation.sentRepliesOldestFirst.map((sentReply) => (
                  <WecomSentReplyCard key={sentReply.id} sentReply={sentReply} />
                ))}
                <div ref={pendingDraftsRef}>
                  {selectedConversation.draftsOldestFirst.map((draft) => (
                    <WecomDraftCard key={draft.id} draft={draft} />
                  ))}
                </div>
              </div>
            </>
          ) : conversations.length > 0 ? (
            <div className={PLACEHOLDER}>{WECOM_COPY.pickContact}</div>
          ) : null}
        </section>
      </div>
    </div>
  )
}
