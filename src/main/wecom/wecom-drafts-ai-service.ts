// Generates WeCom reply suggestions through Orca's existing text-generation agents and model catalog.
import { homedir } from 'node:os'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { listCommitMessageAgentCapabilities } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../shared/source-control/ai/generation/commit-message-host-key'
import { getDefaultSourceControlAiSettings } from '../../shared/source-control/ai/settings/source-control-ai-settings'
import { getTextGenerationModels } from '../../shared/source-control/ai/settings/source-control-ai-model-selection'
import {
  resolveSourceControlAiForOperation,
  type ResolvedSourceControlAiGenerationParams,
  type SourceControlAiSettingsInput
} from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import type {
  WecomDraftAiAgentOption,
  WecomDraftAiCatalog,
  WecomDraftAiSuggestion,
  WecomDraftsResult
} from '../../shared/wecom/wecom-drafts-contract'
import { runGenerationRequest } from '../text-generation/agent-generation-request'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../text-generation/execution/commit-message-agent-environment'
import { spawnSourceControlAgent } from '../text-generation/execution/source-control-agent-launch'
import { buildWecomDraftSuggestionPrompt, sanitizeWecomSuggestion } from './wecom-drafts-ai-prompt'
import { parseSuggestArgs } from './wecom-drafts-ai-request'

export type WecomDraftsAiService = {
  listCatalog: () => Promise<WecomDraftsResult<WecomDraftAiCatalog>>
  suggest: (args: unknown) => Promise<WecomDraftsResult<WecomDraftAiSuggestion>>
}

/** One agent's model list as the main chat picker shows it. */
export type WecomMainChatModelCatalog = {
  models: readonly { id: string; label: string; description?: string }[]
  defaultModelId: string | null
}
export type WecomMainChatModelCatalogs = Readonly<Record<string, WecomMainChatModelCatalog>>

export type WecomDraftsAiServiceDeps = {
  getSettings: () => SourceControlAiSettingsInput
  getAgentEnvResolvers?: () => CommitMessageAgentEnvironmentResolvers | undefined
  /** Models from the same catalog the main chat model dropdown reads (see agent-model-catalog-store). */
  getMainChatModelCatalogs?: (
    agentIds: readonly string[]
  ) => Promise<WecomMainChatModelCatalogs> | WecomMainChatModelCatalogs
  runGeneration?: typeof runGenerationRequest
  prepareEnv?: typeof prepareLocalCommitMessageAgentEnv
}

export function buildWecomDraftAiCatalog(
  settings: SourceControlAiSettingsInput,
  mainChatCatalogs: WecomMainChatModelCatalogs = {}
): WecomDraftAiCatalog {
  const source = settings.sourceControlAi ?? getDefaultSourceControlAiSettings()
  const legacy = settings.commitMessageAi
  const agents: WecomDraftAiAgentOption[] = []
  for (const capability of listCommitMessageAgentCapabilities('commitMessage')) {
    if (!isTuiAgentEnabled(capability.id, settings.disabledTuiAgents)) {
      continue
    }
    const mainCatalog = mainChatCatalogs[capability.id]
    const rawModels =
      mainCatalog !== undefined
        ? mainCatalog.models.map((model) => ({
            id: model.id,
            label: model.label,
            ...(model.description ? { description: model.description } : {})
          }))
        : getTextGenerationModels(
            capability.models,
            source,
            legacy,
            LOCAL_COMMIT_MESSAGE_HOST_KEY,
            capability.id
          ).map((model) => {
            const description =
              'description' in model && typeof model.description === 'string'
                ? model.description
                : undefined
            return {
              id: model.id,
              label: model.label,
              ...(description ? { description } : {})
            }
          })
    const seenIds = new Set<string>()
    const models = rawModels.filter((model) => {
      if (!model.id || seenIds.has(model.id)) {
        return false
      }
      // Static agents (e.g. DSH) can only run models their CLI spec accepts.
      if (
        capability.modelSource === 'static' &&
        !capability.models.some((candidate) => candidate.id === model.id)
      ) {
        return false
      }
      seenIds.add(model.id)
      return true
    })
    if (models.length === 0) {
      continue
    }
    const configuredDefault = mainCatalog?.defaultModelId ?? capability.defaultModelId
    const defaultModelId = models.some((model) => model.id === configuredDefault)
      ? configuredDefault
      : capability.defaultModelId && models.some((model) => model.id === capability.defaultModelId)
        ? capability.defaultModelId
        : models[0].id
    agents.push({
      id: capability.id,
      label: capability.label,
      defaultModelId,
      models
    })
  }

  const resolved = resolveSourceControlAiForOperation({ settings, operation: 'commitMessage' })
  if (resolved.ok) {
    const { agentId, model } = resolved.value.params
    const agent = agents.find((candidate) => candidate.id === agentId)
    if (agent && agent.models.some((candidate) => candidate.id === model)) {
      return { agents, defaultAgentId: agent.id, defaultModelId: model }
    }
    if (agent) {
      return { agents, defaultAgentId: agent.id, defaultModelId: agent.defaultModelId }
    }
  }
  const fallback = agents[0]
  return {
    agents,
    defaultAgentId: fallback?.id ?? null,
    defaultModelId: fallback?.defaultModelId ?? null
  }
}

export function createWecomDraftsAiService(deps: WecomDraftsAiServiceDeps): WecomDraftsAiService {
  const runGeneration = deps.runGeneration ?? runGenerationRequest
  const prepareEnv = deps.prepareEnv ?? prepareLocalCommitMessageAgentEnv

  const readCatalog = async (): Promise<WecomDraftAiCatalog> => {
    const settings = deps.getSettings()
    const agentIds = listCommitMessageAgentCapabilities('commitMessage').map(
      (capability) => capability.id
    )
    let mainChatCatalogs: WecomMainChatModelCatalogs = {}
    if (deps.getMainChatModelCatalogs) {
      try {
        mainChatCatalogs = await deps.getMainChatModelCatalogs(agentIds)
      } catch {
        // Fall back to saved source-control catalogs if the main chat catalog cannot be read.
        mainChatCatalogs = {}
      }
    }
    return buildWecomDraftAiCatalog(settings, mainChatCatalogs)
  }

  return {
    listCatalog: async () => {
      try {
        return { ok: true, data: await readCatalog() }
      } catch (error) {
        return {
          ok: false,
          code: 'ai-unavailable',
          error: error instanceof Error ? error.message : '读取模型列表失败'
        }
      }
    },
    suggest: async (args) => {
      const parsed = parseSuggestArgs(args)
      if (!parsed.ok) {
        return { ok: false, code: 'invalid-input', error: parsed.error }
      }
      const input = parsed.value
      let catalog: WecomDraftAiCatalog
      try {
        catalog = await readCatalog()
      } catch (error) {
        return {
          ok: false,
          code: 'ai-unavailable',
          error: error instanceof Error ? error.message : '读取模型列表失败'
        }
      }
      if (catalog.agents.length === 0) {
        return {
          ok: false,
          code: 'ai-unavailable',
          error: '没有可用的 AI Agent，请先在 Orca 设置里启用一个 Agent'
        }
      }
      const agent = catalog.agents.find((candidate) => candidate.id === input.agentId)
      const selectedModel = agent?.models.find((candidate) => candidate.id === input.model)
      if (!agent || !selectedModel) {
        return { ok: false, code: 'invalid-input', error: '所选模型不可用，请重新选择模型' }
      }
      const settings = deps.getSettings()
      const agentCommandOverride = settings.agentCmdOverrides?.[input.agentId]?.trim()
      const params: ResolvedSourceControlAiGenerationParams = {
        agentId: input.agentId,
        model: selectedModel.id,
        ...(agentCommandOverride ? { agentCommandOverride } : {})
      }
      const prompt = buildWecomDraftSuggestionPrompt({
        senderName: input.senderName,
        messages: input.messages,
        presetName: input.presetName,
        presetInstruction: input.presetInstruction,
        currentDraft: input.currentDraft
      })
      const startedAt = Date.now()
      try {
        const prepared = await prepareEnv(input.agentId, deps.getAgentEnvResolvers?.())
        if (!prepared.ok) {
          return { ok: false, code: 'ai-unavailable', error: prepared.error }
        }
        const outcome = await runGeneration({
          params,
          prompt,
          target: {
            kind: 'local',
            cwd: homedir(),
            ...(prepared.env ? { env: prepared.env } : {})
          },
          operation: 'dictation-cleanup',
          spawnAgent: spawnSourceControlAgent
        })
        if (!outcome.success) {
          return {
            ok: false,
            code: 'ai-failed',
            error: outcome.error || 'AI 生成回复失败'
          }
        }
        const text = sanitizeWecomSuggestion(outcome.rawOutput)
        if (!text) {
          return {
            ok: false,
            code: 'ai-failed',
            error: 'AI 没有返回可用的回复内容，请重试或换一个模型'
          }
        }
        return {
          ok: true,
          data: {
            text,
            agentId: agent.id,
            agentLabel: agent.label,
            model: selectedModel.id,
            elapsedMs: Date.now() - startedAt
          }
        }
      } catch (error) {
        return {
          ok: false,
          code: 'ai-failed',
          error: error instanceof Error ? error.message : 'AI 生成回复失败'
        }
      }
    }
  }
}
