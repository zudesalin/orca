import { describe, expect, it } from 'vitest'
import type { AgentSessionContextUsage } from '../agent-session/conversation-context/agent-session-context-usage'
import {
  clampNativeChatAutoCompactThresholdPercent,
  normalizeNativeChatAutoCompactThresholdPercent,
  providerOwnsAutoCompaction,
  shouldAutoCompactContext
} from './native-chat-auto-compact'

const estimate = (usedTokens: number, windowTokens: number): AgentSessionContextUsage => ({
  used: {
    kind: 'estimate',
    usage: {
      inputTokens: usedTokens,
      cacheCreationInputTokens: 0,
      cacheReadInputTokens: 0,
      outputTokens: 1
    },
    capturedAt: 1
  },
  window: { tokens: windowTokens, capturedAt: 1 }
})

const report = (percentage: number, autoCompactAtTokens?: number): AgentSessionContextUsage => ({
  used: {
    kind: 'report',
    model: 'claude',
    usedTokens: Math.round(percentage * 10_000),
    windowTokens: 1_000_000,
    percentage,
    ...(autoCompactAtTokens === undefined ? {} : { autoCompactAtTokens }),
    categories: [],
    capturedAt: 1
  }
})

describe('native chat auto-compact threshold', () => {
  it('keeps the default off and clamps values to whole percents 1-99', () => {
    expect(normalizeNativeChatAutoCompactThresholdPercent(undefined)).toBe(0)
    expect(clampNativeChatAutoCompactThresholdPercent(-5)).toBe(0)
    expect(clampNativeChatAutoCompactThresholdPercent(0)).toBe(0)
    expect(clampNativeChatAutoCompactThresholdPercent(79.6)).toBe(80)
    expect(clampNativeChatAutoCompactThresholdPercent(150)).toBe(99)
    expect(clampNativeChatAutoCompactThresholdPercent(Number.NaN)).toBe(0)
    expect(shouldAutoCompactContext(0, estimate(950_000, 1_000_000))).toBe(false)
  })

  it('uses the same rounded estimate the ring shows for reports, percentages and estimates', () => {
    const near = estimate(796_000, 1_000_000)
    expect(shouldAutoCompactContext(80, near)).toBe(true)
    expect(shouldAutoCompactContext(81, near)).toBe(false)
    expect(shouldAutoCompactContext(80, report(80))).toBe(true)
    expect(shouldAutoCompactContext(80, report(79.6))).toBe(false)
    expect(
      shouldAutoCompactContext(70, {
        used: { kind: 'percentage', percentage: 70.2, capturedAt: 1 }
      })
    ).toBe(true)
    expect(shouldAutoCompactContext(50, { used: { kind: 'unknown', capturedAt: 1 } })).toBe(false)
  })

  it('leaves compaction to a provider whose own threshold triggers first', () => {
    const nativeAt90 = report(92, 900_000)
    expect(providerOwnsAutoCompaction(nativeAt90, 95)).toBe(true)
    expect(shouldAutoCompactContext(95, nativeAt90)).toBe(false)
    expect(shouldAutoCompactContext(80, nativeAt90)).toBe(true)
    expect(shouldAutoCompactContext(90, report(95))).toBe(true)
  })
})
