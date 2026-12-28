// Compact any host chat (main, work or bot) once a finished turn leaves context at the host's
// configured share, so every chat follows the same threshold and estimate.

import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionHost } from '../host/structured-agent-session-host'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { agentSessionConversationCommandFields } from '#shared/agent-session/conversation-context/agent-session-conversation-command'
import { computeAgentSessionPayloadFingerprint } from '#shared/agent-session/lifecycle/operations/agent-session-mutation-envelope'
import { randomUUID } from 'node:crypto'
import { createStructuredAgentSessionOperationId } from '#shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import type { AgentJournalTurnLifecycleState } from '#shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import {
  clampNativeChatContextWindowTokens,
  DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
} from '#shared/native-chat/native-chat-context-window'
import {
  normalizeNativeChatAutoCompactThresholdPercent,
  shouldAutoCompactContext
} from '#shared/native-chat/native-chat-auto-compact'

const AUTO_COMPACTION_CALLER = { callerKey: 'trusted-local:auto-compaction' }

export type StructuredAutoCompactionTurn = {
  thresholdPercent: number
  /** Host-wide context-window override in tokens (0 follows the model). */
  contextWindowTokens?: number
  turnId: string
  turnState: AgentJournalTurnLifecycleState
  usage: AgentSessionContextUsage | undefined
  pending: number
  queued: number
  compactSupported: boolean
}

/** A finished non-command turn with no waiting work is the only point an automatic compaction may start. */
export function autoCompactionDueForTurn(turn: StructuredAutoCompactionTurn): boolean {
  const threshold = normalizeNativeChatAutoCompactThresholdPercent(turn.thresholdPercent)
  if (threshold === 0 || !turn.compactSupported || turn.turnState !== 'completed') {
    return false
  }
  if (turn.pending > 0 || turn.queued > 0 || isStructuredAgentSessionCommandTurnId(turn.turnId)) {
    return false
  }
  return shouldAutoCompactContext(threshold, turn.usage, turn.contextWindowTokens ?? 0)
}

/** Reads the host lazily: it starts while the host is still being built. */
export function startStructuredAgentSessionAutoCompaction(
  hostContext: () => StructuredAgentSessionMutationContext,
  host: Pick<
    StructuredAgentSessionHost,
    'conversationCommand' | 'releaseIdleSession' | 'subscribeTurnCompletions'
  >
): { dispose: () => void } {
  let built: StructuredAgentSessionMutationContext | undefined
  const ctx = () => (built ??= hostContext())
  const inFlight = new Set<string>()
  // Agents started only to compact: let go once that compaction has run.
  const releaseAfter = new Map<string, 'sent' | 'running'>()
  let disposed = false
  const threshold = () =>
    disposed
      ? 0
      : normalizeNativeChatAutoCompactThresholdPercent(
          ctx().deps.autoCompaction?.thresholdPercent()
        )
  const contextWindowTokens = () =>
    disposed
      ? DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
      : clampNativeChatContextWindowTokens(
          ctx().deps.autoCompaction?.contextWindowTokens?.() ??
            DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
        )
  const warn = (message: string, sessionId: string, error: unknown) =>
    ctx().deps.logger.warn(message, { scope: 'auto-compaction', sessionId, error })

  const compact = async (sessionId: string): Promise<void> => {
    const context = ctx()
    const result = await host.conversationCommand(AUTO_COMPACTION_CALLER, {
      envelope: {
        sessionId,
        clientOperationId: createStructuredAgentSessionOperationId(randomUUID, context.now()),
        expectedRuntimeFence: structuredAgentSessionConversationFence(
          context.deps.store,
          sessionId
        ),
        payloadFingerprint: computeAgentSessionPayloadFingerprint({
          method: 'agentSession.conversationCommand',
          sessionId,
          fields: agentSessionConversationCommandFields('compact')
        })
      },
      command: 'compact',
      idle: true
    })
    const refusal = result.ok
      ? result.value.state === 'completed' && result.value.error
      : result.refusal.message
    if (refusal) {
      throw new Error(refusal)
    }
  }

  const consider = async (sessionId: string, turnId: string): Promise<void> => {
    if (inFlight.has(sessionId) || threshold() === 0) {
      return
    }
    inFlight.add(sessionId)
    let releaseSet = false
    try {
      const context = ctx()
      const record = context.deps.store.getRecord(sessionId)
      if (
        !record ||
        context.deps.store.isSessionExplicitlyClosed(sessionId) ||
        threshold() === 0 ||
        context.deps.agents.capabilities(record.provider)?.compact !== true ||
        context.deps.usageLimitAutoContinue?.isWorkspaceAsleep(
          record.location.workspaceId,
          record.location.executionHostId
        ) === true
      ) {
        return
      }
      const { journal } = await context.conversation(sessionId)
      const [turn, pending, queued] = await Promise.all([
        journal.reads.newestTurn(),
        journal.reads.pendingSubmissions(),
        journal.queuedMessages.list()
      ])
      if (turn?.turnId !== turnId) {
        return
      }
      const wantedThreshold = threshold()
      const wantedContextWindowTokens = contextWindowTokens()
      if (
        wantedThreshold === 0 ||
        !autoCompactionDueForTurn({
          thresholdPercent: wantedThreshold,
          contextWindowTokens: wantedContextWindowTokens,
          turnId,
          turnState: turn.state,
          usage: turn.contextUsage,
          pending: pending.length,
          queued: queued.length,
          compactSupported: true
        })
      ) {
        return
      }
      // The setting or the chat may have moved during the reads.
      const latest = ctx()
      const current = latest.deps.store.getRecord(sessionId)
      if (
        !current ||
        latest.deps.store.isSessionExplicitlyClosed(sessionId) ||
        latest.deps.agents.capabilities(current.provider)?.compact !== true
      ) {
        return
      }
      if (!latest.sessions.get(sessionId)?.child) {
        releaseAfter.set(sessionId, 'sent')
        releaseSet = true
      }
      await compact(sessionId)
    } catch (error) {
      if (releaseSet) {
        releaseAfter.delete(sessionId)
      }
      warn('auto compaction was not sent', sessionId, error)
    } finally {
      inFlight.delete(sessionId)
    }
  }

  const unsubscribe = host.subscribeTurnCompletions({
    id: 'host-auto-compaction',
    emit: (event) => {
      if (event.type !== 'completion') {
        return
      }
      const { sessionId, turnId, outcome, awaitingUser } = event.completion
      if (outcome !== 'success' || awaitingUser) {
        return
      }
      void consider(sessionId, turnId)
    },
    onObserved: (sessionId, running) => {
      const state = releaseAfter.get(sessionId)
      if (state === 'sent' && running) {
        releaseAfter.set(sessionId, 'running')
      } else if (state === 'running' && !running) {
        releaseAfter.delete(sessionId)
        void host
          .releaseIdleSession(sessionId)
          .catch((error: unknown) =>
            warn('auto compaction could not release the agent', sessionId, error)
          )
      }
    },
    onClosed: (sessionId) => {
      releaseAfter.delete(sessionId)
      inFlight.delete(sessionId)
    }
  })
  return {
    dispose: () => {
      disposed = true
      unsubscribe()
      inFlight.clear()
      releaseAfter.clear()
    }
  }
}
