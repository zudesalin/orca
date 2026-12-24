import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'

export type HostModelCatalogReadParams = {
  agent: AgentType
  sessionId: string
  selectedModel?: string
  worktree?: string
}

export function readHostModelCatalog(
  target: RuntimeClientTarget,
  params: HostModelCatalogReadParams,
  waitForListing: boolean,
  relist = false
): Promise<AgentSessionModelCatalogResult> {
  return callStructuredAgentSession<AgentSessionModelCatalogResult>(
    target,
    'agentSession.modelCatalog',
    relist
      ? { ...params, relist: true as const, waitForListing: true as const }
      : waitForListing
        ? { ...params, waitForListing }
        : params
  )
}
