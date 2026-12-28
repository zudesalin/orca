// Orca's context auto-compaction threshold: one percentage shared by main, work and bot chats on a host.

import {
  contextTokensFromUsage,
  type AgentSessionContextUsage
} from '../agent-session/conversation-context/agent-session-context-usage'

export const NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MIN_PERCENT = 1
export const NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MAX_PERCENT = 99
/** 0 leaves the threshold off, so agents keep their own auto-compaction and people compact by hand. */
export const DEFAULT_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT = 0
/** What the inline editor suggests when no threshold is set. */
export const SUGGESTED_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT = 80

/** Rounds to a whole percent; 0 and below turn it off, and the top stays below a full window. */
export function clampNativeChatAutoCompactThresholdPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT
  }
  const rounded = Math.round(value)
  if (rounded <= 0) {
    return DEFAULT_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT
  }
  return Math.min(
    NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MAX_PERCENT,
    Math.max(NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MIN_PERCENT, rounded)
  )
}

export function normalizeNativeChatAutoCompactThresholdPercent(value: unknown): number {
  return typeof value === 'number'
    ? clampNativeChatAutoCompactThresholdPercent(value)
    : DEFAULT_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT
}

export type NativeChatAutoCompactUsage = {
  /** The share the context ring shows: report percentages raw, estimates rounded like the ring. */
  percentage: number
  usedTokens: number | null
  windowTokens: number | null
}

/** The same measurement the context ring displays, so the threshold compares one estimate everywhere. */
export function nativeChatAutoCompactUsage(
  usage: AgentSessionContextUsage | null | undefined
): NativeChatAutoCompactUsage | null {
  const used = usage?.used
  if (!used) {
    return null
  }
  if (used.kind === 'report') {
    return {
      percentage: used.percentage,
      usedTokens: used.usedTokens,
      windowTokens: used.windowTokens
    }
  }
  if (used.kind === 'percentage') {
    return { percentage: Math.round(used.percentage), usedTokens: null, windowTokens: null }
  }
  if (used.kind !== 'estimate' || !usage?.window || usage.window.tokens <= 0) {
    return null
  }
  const usedTokens = contextTokensFromUsage(used.usage)
  return {
    percentage: Math.round((usedTokens / usage.window.tokens) * 100),
    usedTokens,
    windowTokens: usage.window.tokens
  }
}

/**
 * A provider whose own auto-compaction triggers at or below the configured threshold compacts first;
 * waiting for it avoids a second compaction of the same context.
 */
export function providerOwnsAutoCompaction(
  usage: AgentSessionContextUsage | null | undefined,
  thresholdPercent: number
): boolean {
  const used = usage?.used
  const threshold = normalizeNativeChatAutoCompactThresholdPercent(thresholdPercent)
  if (
    threshold === 0 ||
    used?.kind !== 'report' ||
    used.autoCompactAtTokens === undefined ||
    used.windowTokens <= 0
  ) {
    return false
  }
  return (used.autoCompactAtTokens / used.windowTokens) * 100 <= threshold
}

export function shouldAutoCompactContext(
  thresholdPercent: number,
  usage: AgentSessionContextUsage | null | undefined
): boolean {
  const threshold = normalizeNativeChatAutoCompactThresholdPercent(thresholdPercent)
  if (threshold === 0) {
    return false
  }
  const measured = nativeChatAutoCompactUsage(usage)
  if (!measured || measured.percentage < threshold) {
    return false
  }
  return !providerOwnsAutoCompaction(usage, threshold)
}
