// Read-only view of the main chat's model catalog for WeCom's model picker.
import type { AgentModelCatalogEntry } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { structuredAgentSessionSeedCatalog } from '../../shared/agent-session/options/model-catalog/structured-agent-session-seed-catalog'
import type {
  WecomMainChatModelCatalog,
  WecomMainChatModelCatalogs
} from './wecom-drafts-ai-service'

function catalogFromEntry(entry: AgentModelCatalogEntry): WecomMainChatModelCatalog {
  const models = entry.models.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.description ? { description: model.description } : {})
  }))
  const configured = entry.configured?.modelId
  const defaultModelId =
    configured && models.some((model) => model.id === configured)
      ? configured
      : (entry.models.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null)
  return { models, defaultModelId }
}

function catalogFromSeed(agentId: string): WecomMainChatModelCatalog | null {
  const seed = structuredAgentSessionSeedCatalog(agentId).models
  if (seed.length === 0) {
    return null
  }
  const models = seed.map((model) => ({
    id: model.id,
    label: model.label,
    ...(model.description ? { description: model.description } : {})
  }))
  const defaultModelId = seed.find((model) => model.isDefault)?.id ?? models[0]?.id ?? null
  return { models, defaultModelId }
}

/** Uses the saved main-chat catalogs (and Claude/Codex seeds) the native chat picker reads. */
export async function readWecomMainChatModelCatalogs(
  agentIds: readonly string[]
): Promise<WecomMainChatModelCatalogs> {
  try {
    const { attachAgentModelCatalogPersistenceOnce } =
      await import('../runtime/agent-session/model-catalog/structured-agent-model-catalog-wiring')
    await attachAgentModelCatalogPersistenceOnce(getProfileUserDataPath())
  } catch {
    // Use whatever the in-memory catalog already holds when persistence is unavailable.
  }
  const catalogs: Record<string, WecomMainChatModelCatalog> = {}
  for (const agentId of agentIds) {
    const entries = agentModelCatalogStore
      .entriesForAgent(agentId)
      .filter((entry) => !entry.unavailable && entry.models.length > 0)
      .sort(
        (left, right) =>
          right.fetchedAt - left.fetchedAt ||
          Number(Boolean(right.configured)) - Number(Boolean(left.configured))
      )
    const entry = entries[0]
    const catalog = entry ? catalogFromEntry(entry) : catalogFromSeed(agentId)
    if (catalog && catalog.models.length > 0) {
      catalogs[agentId] = catalog
    }
  }
  return catalogs
}
