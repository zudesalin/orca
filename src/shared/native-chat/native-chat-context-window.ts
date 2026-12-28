// Host-wide context-window override shared by main and work chats. 0 follows the model's own window.

import type { StructuredAgentContextUsage } from '../agent-session/conversation-context/structured-agent-session-context-usage'

export const NATIVE_CHAT_CONTEXT_WINDOW_MIN_TOKENS = 1_000
export const NATIVE_CHAT_CONTEXT_WINDOW_MAX_TOKENS = 10_000_000
/** 0 leaves the provider's window in charge, so the ring and threshold follow the model. */
export const DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS = 0

/** Rounds to whole tokens; 0 and below mean automatic, and positive values stay within sane bounds. */
export function clampNativeChatContextWindowTokens(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
  }
  const rounded = Math.round(value)
  if (rounded <= 0) {
    return DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
  }
  return Math.min(
    NATIVE_CHAT_CONTEXT_WINDOW_MAX_TOKENS,
    Math.max(NATIVE_CHAT_CONTEXT_WINDOW_MIN_TOKENS, rounded)
  )
}

export function normalizeNativeChatContextWindowTokens(value: unknown): number {
  return typeof value === 'number'
    ? clampNativeChatContextWindowTokens(value)
    : DEFAULT_NATIVE_CHAT_CONTEXT_WINDOW_TOKENS
}

/** The denominator the ring and threshold compare against, preferring the host override. */
export function resolveNativeChatContextWindowTokens(
  overrideTokens: number | null | undefined,
  modelWindowTokens: number | null | undefined
): number | null {
  const override = normalizeNativeChatContextWindowTokens(overrideTokens)
  if (override > 0) {
    return override
  }
  return typeof modelWindowTokens === 'number' &&
    Number.isFinite(modelWindowTokens) &&
    modelWindowTokens > 0
    ? modelWindowTokens
    : null
}

/** Rewrites the window and percentage the ring shows when a host override is set. */
export function applyNativeChatContextWindowOverride(
  usage: StructuredAgentContextUsage,
  overrideTokens: number
): StructuredAgentContextUsage {
  const override = normalizeNativeChatContextWindowTokens(overrideTokens)
  if (override === 0 || usage.usedTokens === null) {
    return usage
  }
  return {
    ...usage,
    windowTokens: override,
    percentage: Math.round((usage.usedTokens / override) * 100)
  }
}
