import type { StructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

/** Steering chats join the running turn; queue-only chats cancel it and take mail next. */
export function structuredMailDelivery(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
): 'queue' | 'now' {
  const provider = host.deps.store.getRecord(sessionId)?.provider
  if (!provider) {
    return 'queue'
  }
  const steering =
    host.deps.adapter.steeringMode?.(sessionId) ?? host.deps.agents.capabilities(provider)?.steering
  return steering === 'queue' ? 'now' : 'queue'
}
