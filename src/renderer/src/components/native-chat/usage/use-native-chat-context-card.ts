import { useMemo } from 'react'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatContextCompactionControl } from './native-chat-context-compaction'
import type { NativeChatContextUsageSummary } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import { useNativeChatContextCompaction } from './use-native-chat-context-compaction'
import { useNativeChatContextUsageSummary } from './use-native-chat-context-usage-summary'

export type NativeChatContextCardState = {
  usage: NativeChatContextUsageSummary
  compaction: NativeChatContextCompactionControl
}

/** Inputs the context-usage ring and its compaction action need; null without usage. */
export function useNativeChatContextCard(
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  agent: AgentType
): NativeChatContextCardState | null {
  const usage = useNativeChatContextUsageSummary(structuredTransport)
  const compaction = useNativeChatContextCompaction(structuredTransport, agent)
  return useMemo(() => (usage ? { usage, compaction } : null), [compaction, usage])
}
