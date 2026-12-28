import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { cn } from '@/lib/class-names'
import type {
  ComputerSyncSessionListResult,
  ComputerSyncSessionResult,
  SessionArchive,
  SessionArchiveItem,
  SessionArchiveSummary
} from '../../../../../shared/computer-sync/computer-sync-session'

function formatTimestamp(value: number): string {
  try {
    return uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
  } catch {
    return new Date(value).toISOString()
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function messageText(body: unknown): string {
  if (!isObject(body)) {
    return ''
  }
  if (Array.isArray(body.blocks)) {
    const pieces: string[] = []
    for (const block of body.blocks) {
      if (!isObject(block)) {
        continue
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        if (block.text) {
          pieces.push(block.text)
        }
      } else if (typeof block.type === 'string') {
        pieces.push(`[${block.type}]`)
      }
    }
    if (pieces.length > 0) {
      return pieces.join('\n')
    }
  }
  if (typeof body.text === 'string') {
    return body.text
  }
  if (typeof body.content === 'string') {
    return body.content
  }
  return ''
}

function genericText(body: unknown): string {
  if (!isObject(body)) {
    return ''
  }
  for (const key of ['text', 'title', 'message', 'note', 'preview']) {
    if (typeof body[key] === 'string' && body[key]) {
      return body[key]
    }
  }
  return ''
}

function roleLabel(role: string | null, t: ReturnType<typeof useTranslate>): string {
  switch (role) {
    case 'user':
      return t('settings.general.computerSync.chatRoleYou', 'You')
    case 'assistant':
      return t('settings.general.computerSync.chatRoleAssistant', 'Assistant')
    case 'reasoning':
      return t('settings.general.computerSync.chatRoleReasoning', 'Reasoning')
    case 'system':
      return t('settings.general.computerSync.chatRoleSystem', 'System')
    default:
      return role ?? 'Message'
  }
}

function toolSummary(item: SessionArchiveItem): { name: string; detail: string } {
  const body = isObject(item.body) ? item.body : {}
  const name = typeof body.name === 'string' ? body.name : item.kind
  const input = isObject(body.input) ? body.input : null
  const detail =
    input && typeof input.command === 'string'
      ? input.command
      : input && typeof input.target_directory === 'string'
        ? input.target_directory
        : genericText(input) || JSON.stringify(body.input ?? {}, null, 2)
  return { name, detail }
}

function SessionTranscriptItem({
  item,
  t
}: {
  item: SessionArchiveItem
  t: ReturnType<typeof useTranslate>
}): React.JSX.Element | null {
  const body = item.body
  if (item.kind === 'message') {
    const text = messageText(body)
    if (!text) {
      return null
    }
    const role = item.role ?? (isObject(body) && typeof body.role === 'string' ? body.role : null)
    return (
      <div
        className={cn(
          'rounded-md border border-border/60 p-2 text-xs',
          role === 'user' ? 'bg-muted/50' : 'bg-background',
          role === 'reasoning' && 'text-muted-foreground'
        )}
      >
        <div className="mb-1 text-3xs font-semibold tracking-wide text-muted-foreground uppercase">
          {roleLabel(role, t)}
        </div>
        <div className="whitespace-pre-wrap break-words">{text}</div>
      </div>
    )
  }
  if (item.kind === 'tool-call') {
    const tool = toolSummary(item)
    const bodyRecord = isObject(body) ? body : {}
    const state =
      typeof bodyRecord.state === 'string'
        ? bodyRecord.state
        : typeof bodyRecord.exitCode === 'number'
          ? `exit ${bodyRecord.exitCode}`
          : ''
    return (
      <details className="rounded-md border border-border/60 p-2 text-xs">
        <summary className="cursor-pointer text-muted-foreground">
          {t('settings.general.computerSync.chatTool', 'Tool')} · {tool.name}
          {state ? ` · ${state}` : ''}
        </summary>
        <pre className="mt-1.5 max-h-52 overflow-auto scrollbar-sleek whitespace-pre-wrap break-words rounded bg-muted/40 p-1.5 font-mono text-2xs">
          {tool.detail}
        </pre>
      </details>
    )
  }
  if (item.kind === 'status' || item.kind === 'bot-item-note' || item.kind === 'diff') {
    const text = genericText(body)
    if (!text) {
      return null
    }
    return <div className="px-1 text-2xs text-muted-foreground">{text}</div>
  }
  return null
}

function SessionTranscript({
  archive,
  loading,
  error,
  t
}: {
  archive: SessionArchive | null
  loading: boolean
  error: string | null
  t: ReturnType<typeof useTranslate>
}): React.JSX.Element {
  if (loading) {
    return (
      <div className="border-t border-border p-2 text-xs text-muted-foreground">
        {t('settings.general.computerSync.chatLoading', 'Loading chat…')}
      </div>
    )
  }
  if (error) {
    return <div className="border-t border-border p-2 text-xs text-destructive">{error}</div>
  }
  if (!archive) {
    return (
      <div className="border-t border-border p-2 text-xs text-muted-foreground">
        {t('settings.general.computerSync.chatUnavailable', 'This chat copy is incomplete here.')}
      </div>
    )
  }
  const rows = archive.items.flatMap((item) => {
    const row = <SessionTranscriptItem item={item} t={t} />
    return row ? [{ id: item.id, row }] : []
  })
  if (rows.length === 0) {
    return (
      <div className="border-t border-border p-2 text-xs text-muted-foreground">
        {t('settings.general.computerSync.chatEmpty', 'No displayable messages in this chat.')}
      </div>
    )
  }
  return (
    <div className="max-h-96 space-y-2 overflow-y-auto scrollbar-sleek border-t border-border p-2">
      {rows.map(({ id, row }) => (
        <div key={id}>{row}</div>
      ))}
    </div>
  )
}

/** Read-only browser for completed bot chat snapshots this computer has archived or received. */
export function ComputerSyncChatViewer({
  refreshKey
}: {
  refreshKey: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const mountedRef = useRef(true)
  const [sessions, setSessions] = useState<SessionArchiveSummary[]>([])
  const [openSessionId, setOpenSessionId] = useState<string | null>(null)
  const [archive, setArchive] = useState<SessionArchive | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refreshSessions = useCallback(async (): Promise<void> => {
    try {
      const result = await callRuntimeRpc<ComputerSyncSessionListResult>(
        { kind: 'local' },
        'computerSync.sessions',
        null
      )
      if (!mountedRef.current) {
        return
      }
      setSessions(result.sessions)
    } catch {
      // The session list is optional to the sync status panel; a failed poll keeps the last list.
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void refreshSessions()
    return () => {
      mountedRef.current = false
    }
  }, [refreshSessions, refreshKey])

  const toggleSession = async (sessionId: string): Promise<void> => {
    if (openSessionId === sessionId) {
      setOpenSessionId(null)
      setArchive(null)
      setError(null)
      return
    }
    setOpenSessionId(sessionId)
    setArchive(null)
    setError(null)
    setLoading(true)
    try {
      const result = await callRuntimeRpc<ComputerSyncSessionResult>(
        { kind: 'local' },
        'computerSync.session',
        { sessionId }
      )
      if (!mountedRef.current) {
        return
      }
      setArchive(result.session)
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) {
        setLoading(false)
      }
    }
  }

  if (sessions.length === 0) {
    return null
  }

  return (
    <div className="space-y-2 border-t border-border pt-3 text-xs">
      <div className="text-muted-foreground">
        {t('settings.general.computerSync.syncedChats', 'Synced bot chats')} ({sessions.length})
      </div>
      <ul className="space-y-2">
        {sessions.map((session) => {
          const open = openSessionId === session.sessionId
          return (
            <li key={session.sessionId} className="overflow-hidden rounded-md border border-border">
              <button
                type="button"
                aria-expanded={open}
                className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 py-1.5 text-left hover:bg-muted/40"
                onClick={() => void toggleSession(session.sessionId)}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {open ? (
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-medium text-foreground">{session.title}</span>
                </span>
                <span className="shrink-0 text-2xs text-muted-foreground">
                  {[
                    session.botName ?? session.botId,
                    session.agent,
                    `${session.itemCount} ${t('settings.general.computerSync.chatMessages', 'messages')}`,
                    session.sourceDeviceName,
                    formatTimestamp(session.updatedAt)
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
              {open ? (
                <SessionTranscript archive={archive} loading={loading} error={error} t={t} />
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
