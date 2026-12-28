import { useMemo } from 'react'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatContextCompactionControl } from './native-chat-context-compaction'
import type { NativeChatAutoCompactControl } from './native-chat-auto-compact-control'
import type { NativeChatContextWindowControl } from './native-chat-context-window-control'
import type { NativeChatContextUsageSummary } from '#shared/native-chat/native-chat-context-usage-summary'
import { useNativeChatAutoCompactThreshold } from './use-native-chat-auto-compact-threshold'
import { useNativeChatContextWindow } from './use-native-chat-context-window'
import { useNativeChatContextCompaction } from './use-native-chat-context-compaction'
import { useNativeChatContextUsageSummary } from './use-native-chat-context-usage-summary'

export type NativeChatContextCardState = {
  usage: NativeChatContextUsageSummary
  compaction: NativeChatContextCompactionControl
  autoCompact: NativeChatAutoCompactControl
  contextWindow: NativeChatContextWindowControl
}

/** Inputs the context-usage ring, compaction action and host context settings need; null without usage. */
export function useNativeChatContextCard(
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType
): NativeChatContextCardState | null {
  const contextWindow = useNativeChatContextWindow(structuredTransport)
  const usage = useNativeChatContextUsageSummary(structuredTransport, contextWindow.overrideTokens)
  const compaction = useNativeChatContextCompaction(structuredTransport, agent)
  const autoCompact = useNativeChatAutoCompactThreshold(structuredTransport)
  return useMemo(
    () => (usage ? { usage, compaction, autoCompact, contextWindow } : null),
    [autoCompact, compaction, contextWindow, usage]
  )
}
