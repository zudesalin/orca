import type { AgentModelUnavailable } from '../../../../shared/agent-session/options/model-catalog/agent-model-unavailable'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'

export async function freshCatalogListsModel(
  catalog: AgentModelCatalogService | undefined,
  { agent, sessionId, model }: { agent: string; sessionId: string; model: string }
): Promise<boolean> {
  if (!catalog) {
    return false
  }
  const operation = catalog.captureRead({ agent, sessionId })
  await catalog.demand({ agent, sessionId, operation })
  // Past its deadline the refresh may not have checked the config, so the old rows still look verified.
  if (!operation.current()) {
    return false
  }
  // Only the probe's listing counts (the live child's may predate the model), and only verified:
  // a failed refresh leaves the old rows behind.
  const listed = catalog.peek(sessionId, true)?.discovered?.models
  return listed?.some((entry) => entry.id === model) === true
}

/** Records a provider refusal for the exact model the ACP turn named, on the built host. */
export function recordAcpUnavailable(
  host: () => Pick<StructuredAgentSessionHost, 'deps'> | null,
  agent: string
): (sessionId: string, modelId: string | undefined, unavailable: AgentModelUnavailable) => void {
  return (sessionId, modelId, unavailable) => {
    if (modelId) {
      host()?.deps.modelCatalog?.markModelUnavailable({
        agent,
        sessionId,
        modelId,
        unavailable
      })
    }
  }
}
