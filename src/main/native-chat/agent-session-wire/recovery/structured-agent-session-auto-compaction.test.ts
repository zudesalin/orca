import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionTurnCompletionEvent } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { StructuredAgentSessionTurnCompletionSubscriber } from '../observations/structured-agent-session-turn-completion-subscribers'
import {
  autoCompactionDueForTurn,
  startStructuredAgentSessionAutoCompaction
} from './structured-agent-session-auto-compaction'

const usageAt = (percentage: number): AgentSessionContextUsage => ({
  used: {
    kind: 'report',
    model: 'claude',
    usedTokens: percentage * 10_000,
    windowTokens: 1_000_000,
    percentage,
    categories: [],
    capturedAt: 1
  }
})

describe('autoCompactionDueForTurn', () => {
  const base = {
    thresholdPercent: 80,
    turnId: 'turn-1',
    turnState: 'completed' as const,
    usage: usageAt(85),
    pending: 0,
    queued: 0,
    compactSupported: true
  }

  it('asks once a finished idle turn crosses the threshold', () => {
    expect(autoCompactionDueForTurn(base)).toBe(true)
    expect(autoCompactionDueForTurn({ ...base, usage: usageAt(79) })).toBe(false)
    expect(autoCompactionDueForTurn({ ...base, thresholdPercent: 0 })).toBe(false)
  })

  it('waits when work or a prompt is outstanding, or the turn was a compaction', () => {
    expect(autoCompactionDueForTurn({ ...base, pending: 1 })).toBe(false)
    expect(autoCompactionDueForTurn({ ...base, queued: 1 })).toBe(false)
    expect(autoCompactionDueForTurn({ ...base, turnState: 'interrupted' })).toBe(false)
    expect(autoCompactionDueForTurn({ ...base, turnId: 'compact:abc' })).toBe(false)
    expect(autoCompactionDueForTurn({ ...base, compactSupported: false })).toBe(false)
  })

  it('measures the turn against the host context-window override', () => {
    const halfFull = usageAt(50)
    expect(autoCompactionDueForTurn({ ...base, usage: halfFull })).toBe(false)
    expect(
      autoCompactionDueForTurn({ ...base, usage: halfFull, contextWindowTokens: 600_000 })
    ).toBe(true)
    expect(
      autoCompactionDueForTurn({ ...base, usage: halfFull, contextWindowTokens: 1_000_000 })
    ).toBe(false)
  })
})

function createHarness(options: {
  threshold: () => number
  compactSupported?: boolean
  contextWindowTokens?: () => number
  percentage?: number
}) {
  const subscribers: StructuredAgentSessionTurnCompletionSubscriber[] = []
  const compactions: string[] = []
  const journals = new Map(
    ['main-chat', 'work-chat'].map((sessionId) => [
      sessionId,
      {
        reads: {
          newestTurn: vi.fn(async () => ({
            turnId: `turn-${sessionId}`,
            state: 'completed' as const,
            contextUsage: usageAt(options.percentage ?? 86)
          })),
          pendingSubmissions: vi.fn(async () => [])
        },
        queuedMessages: { list: vi.fn(async () => []) }
      }
    ])
  )
  const context = {
    deps: {
      store: {
        getRecord: (sessionId: string) => ({ sessionId, provider: 'claude', location: {} }),
        getConversation: () => ({ currentFence: 3 }),
        isSessionExplicitlyClosed: () => false
      },
      agents: {
        capabilities: () => ({ compact: options.compactSupported !== false })
      },
      autoCompaction: {
        thresholdPercent: options.threshold,
        ...(options.contextWindowTokens ? { contextWindowTokens: options.contextWindowTokens } : {})
      },
      logger: { warn: vi.fn() }
    },
    sessions: new Map(),
    conversation: async (sessionId: string) => ({ journal: journals.get(sessionId) }),
    now: () => 1_700_000_000_000
  }
  const host = {
    conversationCommand: vi.fn(
      async (_caller: unknown, params: { envelope: { sessionId: string } }) => {
        compactions.push(params.envelope.sessionId)
        return { ok: true, value: { command: 'compact', state: 'completed' } }
      }
    ),
    releaseIdleSession: vi.fn(async () => {}),
    subscribeTurnCompletions: (subscriber: StructuredAgentSessionTurnCompletionSubscriber) => {
      subscribers.push(subscriber)
      return () => {}
    }
  }
  return { context, host, subscribers, compactions, threshold: options.threshold }
}

function complete(
  subscribers: StructuredAgentSessionTurnCompletionSubscriber[],
  sessionId: string
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: emit only reads type and completion fields in this fixture.
  const event = {
    type: 'completion',
    completion: {
      sessionId,
      turnId: `turn-${sessionId}`,
      outcome: 'success'
    }
  } as AgentSessionTurnCompletionEvent
  subscribers.forEach((subscriber) => subscriber.emit(event))
}

function startAutoCompaction(harness: ReturnType<typeof createHarness>) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the harness supplies only the mutation-context fields auto-compaction reads.
  const context = harness.context as unknown as StructuredAgentSessionMutationContext
  return startStructuredAgentSessionAutoCompaction(
    () => context,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the harness implements only the host calls auto-compaction uses.
    harness.host as never
  )
}

describe('startStructuredAgentSessionAutoCompaction', () => {
  it('compacts main and work chats through the same host threshold', async () => {
    const harness = createHarness({ threshold: () => 80 })
    const runtime = startAutoCompaction(harness)
    complete(harness.subscribers, 'main-chat')
    complete(harness.subscribers, 'work-chat')
    await vi.waitFor(() => expect(harness.compactions).toEqual(['main-chat', 'work-chat']))
    runtime.dispose()
  })

  it('leaves chats alone when the threshold is off or the agent cannot compact', async () => {
    const off = createHarness({ threshold: () => 0 })
    const offRuntime = startAutoCompaction(off)
    complete(off.subscribers, 'main-chat')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(off.compactions).toEqual([])
    offRuntime.dispose()

    const unsupported = createHarness({ threshold: () => 80, compactSupported: false })
    const unsupportedRuntime = startAutoCompaction(unsupported)
    complete(unsupported.subscribers, 'main-chat')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unsupported.compactions).toEqual([])
    unsupportedRuntime.dispose()
  })

  it('compacts main and work chats with the shared context-window override', async () => {
    const withoutOverride = createHarness({ threshold: () => 80, percentage: 50 })
    const withoutRuntime = startAutoCompaction(withoutOverride)
    complete(withoutOverride.subscribers, 'main-chat')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(withoutOverride.compactions).toEqual([])
    withoutRuntime.dispose()

    const withOverride = createHarness({
      threshold: () => 80,
      percentage: 50,
      contextWindowTokens: () => 600_000
    })
    const withRuntime = startAutoCompaction(withOverride)
    complete(withOverride.subscribers, 'main-chat')
    complete(withOverride.subscribers, 'work-chat')
    await vi.waitFor(() => expect(withOverride.compactions).toEqual(['main-chat', 'work-chat']))
    withRuntime.dispose()
  })
})
