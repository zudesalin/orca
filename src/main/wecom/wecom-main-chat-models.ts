// Read-only view of the main chat's live picker catalogs for WeCom's model picker.
import type {
  AgentModelCatalogReadParams,
  AgentModelCatalogService
} from '../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { AGENT_MODEL_CATALOG_PICKER_WAIT_MS } from '../native-chat/agent-model-catalog/agent-model-catalog-listing-waiters'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import { optionCatalogAgent } from '../../shared/agent-session/options/option-catalog-agent'
import { uniqueChatGenerationModels } from '../../shared/agent-session/options/model-catalog/chat-generation-models'
import type {
  WecomMainChatModelCatalog,
  WecomMainChatModelCatalogs
} from './wecom-drafts-ai-service'

export type WecomModelCatalogRuntime = {
  parts: {
    chatHost: {
      structuredAgentModelCatalog: () => Promise<Pick<AgentModelCatalogService, 'read'> | undefined>
    }
  }
}

function catalogFromResult(
  result: AgentSessionModelCatalogResult
): WecomMainChatModelCatalog | null {
  if (result.origin === 'unknown' || result.unavailable) {
    return null
  }
  const models = uniqueChatGenerationModels(
    result.models.map((model) => ({
      id: model.id,
      label: model.label,
      isDefault: model.isDefault,
      ...(model.description ? { description: model.description } : {})
    }))
  )
  if (models.length === 0) {
    return null
  }
  const defaultModelId = models.find((model) => model.isDefault)?.id ?? models[0].id
  return {
    models: models.map(({ id, label, description }) => ({
      id,
      label,
      ...(description ? { description } : {})
    })),
    defaultModelId
  }
}

/** Reads the same live per-agent catalogs the main chat picker reads; unreadable agents are omitted. */
export async function readWecomMainChatModelCatalogs(
  agentIds: readonly string[],
  runtime?: WecomModelCatalogRuntime
): Promise<WecomMainChatModelCatalogs> {
  if (!runtime || agentIds.length === 0) {
    return {}
  }
  const catalog = await runtime.parts.chatHost.structuredAgentModelCatalog()
  if (!catalog) {
    return {}
  }
  const deadline = Date.now() + AGENT_MODEL_CATALOG_PICKER_WAIT_MS
  const request = (agentId: string): AgentModelCatalogReadParams => ({
    agent: optionCatalogAgent(agentId),
    waitForListing: true,
    progress: false,
    deadline
  })
  const entries = await Promise.all(
    agentIds.map(async (agentId) => {
      try {
        return [agentId, catalogFromResult(await catalog.read(request(agentId)))] as const
      } catch {
        return [agentId, null] as const
      }
    })
  )
  const catalogs: Record<string, WecomMainChatModelCatalog> = {}
  for (const [agentId, result] of entries) {
    if (result) {
      catalogs[agentId] = result
    }
  }
  return catalogs
}
