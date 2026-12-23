import { useCallback, useMemo, useRef, useState } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { useTranslate } from '@/i18n/use-translate'
import { nativeChatStructuredSendFailureNotice } from '../composer/submit/native-chat-structured-composer-dispatch'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatContextCompactionControl } from './native-chat-context-compaction'

/** Manual compaction for the context-usage card, through the session's existing `/compact` command. */
export function useNativeChatContextCompaction(
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType
): NativeChatContextCompactionControl {
  const t = useTranslate()
  const [pending, setPending] = useState(false)
  const pendingRef = useRef(false)
  const active = structuredTransport !== undefined && structuredTransport.sessionPending !== true
  const supported = active && structuredTransport.conversationCommands?.includes('compact') === true
  const blockedReason = active && supported ? (structuredTransport.sendBlockedReason ?? null) : null
  const unavailableReason = !active
    ? (structuredTransport?.sessionPendingNotice ??
      t(
        'components.native-chat.contextUsage.noActiveSession',
        'No active chat session to compact.'
      ))
    : !supported
      ? t(
          'components.native-chat.contextUsage.compactUnsupported',
          "This agent can't compact the conversation."
        )
      : blockedReason !== null
        ? blockedReason
        : structuredTransport.sendOut
          ? t(
              'components.native-chat.contextUsage.compactWhileSending',
              'Wait for the current message to finish sending, then compact.'
            )
          : null
  const compacting = structuredTransport?.contextCompacting === true

  const onCompact = useCallback((): void => {
    if (
      !structuredTransport ||
      unavailableReason !== null ||
      pendingRef.current ||
      structuredTransport.contextCompacting === true
    ) {
      return
    }
    pendingRef.current = true
    setPending(true)
    // Like a typed conversation command, reveal the transcript at the press rather than at the reply.
    structuredTransport.onSubmitted?.()
    void structuredTransport
      .dispatchCommand('/compact')
      .then((outcome) => {
        if (!outcome.handled) {
          structuredTransport.onError(
            t(
              'components.native-chat.contextUsage.compactUnsupported',
              "This agent can't compact the conversation."
            )
          )
          return
        }
        // Clear a stale composer error on success; a null error means a transcript row states failure.
        structuredTransport.onError(
          outcome.error,
          outcome.refusedWhile ? { refusedWhile: outcome.refusedWhile } : undefined
        )
      })
      .catch((error: unknown) => {
        const notice = nativeChatStructuredSendFailureNotice(agent, true, error)
        structuredTransport.onError(notice.text, { errorText: notice.errorText })
      })
      .finally(() => {
        pendingRef.current = false
        setPending(false)
      })
  }, [agent, structuredTransport, t, unavailableReason])

  return useMemo(
    () => ({ onCompact, compacting, pending, unavailableReason }),
    [compacting, onCompact, pending, unavailableReason]
  )
}
