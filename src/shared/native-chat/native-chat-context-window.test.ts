import { describe, expect, it } from 'vitest'
import {
  applyNativeChatContextWindowOverride,
  clampNativeChatContextWindowTokens,
  normalizeNativeChatContextWindowTokens,
  resolveNativeChatContextWindowTokens
} from './native-chat-context-window'
import { contextUsageRingReadout, summarizeContextUsage } from './native-chat-context-usage-summary'

describe('native chat context window override', () => {
  it('keeps 0 as follow-model and clamps positive whole token counts', () => {
    expect(normalizeNativeChatContextWindowTokens(undefined)).toBe(0)
    expect(normalizeNativeChatContextWindowTokens('200000')).toBe(0)
    expect(clampNativeChatContextWindowTokens(-1)).toBe(0)
    expect(clampNativeChatContextWindowTokens(0)).toBe(0)
    expect(clampNativeChatContextWindowTokens(Number.NaN)).toBe(0)
    expect(clampNativeChatContextWindowTokens(500)).toBe(1_000)
    expect(clampNativeChatContextWindowTokens(199_600.4)).toBe(199_600)
    expect(clampNativeChatContextWindowTokens(50_000_000)).toBe(10_000_000)
  })

  it('prefers the override and falls back to a known model window', () => {
    expect(resolveNativeChatContextWindowTokens(0, 1_000_000)).toBe(1_000_000)
    expect(resolveNativeChatContextWindowTokens(200_000, 1_000_000)).toBe(200_000)
    expect(resolveNativeChatContextWindowTokens(0, null)).toBeNull()
    expect(resolveNativeChatContextWindowTokens(Number.NaN, 0)).toBeNull()
  })

  it('recomputes the displayed denominator, percentage and category shares', () => {
    const raw = {
      usedTokens: 159_600,
      windowTokens: 1_000_000,
      percentage: 16,
      estimated: true,
      categories: [{ name: 'Messages', tokens: 150_000 }]
    }
    expect(applyNativeChatContextWindowOverride(raw, 0)).toBe(raw)
    const summary = summarizeContextUsage(applyNativeChatContextWindowOverride(raw, 200_000))
    expect(summary.windowTokens).toBe(200_000)
    expect(summary.percentage).toBe(80)
    expect(summary.rows[0]?.percentage).toBe(75)
    expect(contextUsageRingReadout(summary).tokens).toEqual({ used: '159.6k', window: '200k' })
  })

  it('leaves percentage-only usage alone because it has no token counts to rescale', () => {
    const raw = {
      usedTokens: null,
      windowTokens: null,
      percentage: 37,
      estimated: false,
      categories: []
    }
    expect(applyNativeChatContextWindowOverride(raw, 200_000)).toBe(raw)
  })
})
