import { useMemo } from 'react'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import {
  summarizeContextUsage,
  type NativeChatContextUsageSummary
} from '#shared/native-chat/native-chat-context-usage-summary'
import { applyNativeChatContextWindowOverride } from '#shared/native-chat/native-chat-context-window'

/** The ring's input. A terminal-backed chat has no structured journal, so it shows no ring. */
export function useNativeChatContextUsageSummary(
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  contextWindowTokens: number = 0
): NativeChatContextUsageSummary | null {
  const usage = structuredTransport?.contextUsage ?? null
  return useMemo(
    () =>
      usage
        ? summarizeContextUsage(applyNativeChatContextWindowOverride(usage, contextWindowTokens))
        : null,
    [contextWindowTokens, usage]
  )
}
