// Generates WeCom reply suggestions through Orca's existing text-generation agents and model catalog.
import { homedir } from 'node:os'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { listCommitMessageAgentCapabilities } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import {
  chatGenerationModelKey,
  uniqueChatGenerationModels
} from '../../shared/agent-session/options/model-catalog/chat-generation-models'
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
  /** Models from the same live catalog the main chat model dropdown reads (see wecom-main-chat-models). */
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
  const resolved = resolveSourceControlAiForOperation({ settings, operation: 'commitMessage' })
  const preferredAgentId = resolved.ok ? resolved.value.params.agentId : null
  const agents: WecomDraftAiAgentOption[] = []
  for (const capability of listCommitMessageAgentCapabilities('commitMessage')) {
    if (!isTuiAgentEnabled(capability.id, settings.disabledTuiAgents)) {
      continue
    }
    const mainCatalog = mainChatCatalogs[capability.id]
    if (!mainCatalog || mainCatalog.models.length === 0) {
      continue
    }
    const models = uniqueChatGenerationModels(
      mainCatalog.models.map((model) => ({
        id: model.id,
        label: model.label || model.id,
        ...(model.description ? { description: model.description } : {})
      }))
    ).filter(
      (model) =>
        // Static agents (e.g. DSH) can only run models their CLI spec accepts.
        capability.modelSource !== 'static' ||
        capability.models.some((candidate) => candidate.id === model.id)
    )
    if (models.length === 0) {
      continue
    }
    const configuredDefault = [mainCatalog.defaultModelId, capability.defaultModelId].find(
      (candidate): candidate is string =>
        !!candidate && models.some((model) => model.id === candidate)
    )
    agents.push({
      id: capability.id,
      label: capability.label,
      defaultModelId: configuredDefault ?? models[0].id,
      models
    })
  }

  const claimed = new Set<string>()
  const claimOrder = [
    ...agents.filter((agent) => agent.id === preferredAgentId),
    ...agents.filter((agent) => agent.id !== preferredAgentId)
  ]
  for (const agent of claimOrder) {
    agent.models = agent.models.filter((model) => {
      const key = chatGenerationModelKey(model.id)
      if (claimed.has(key)) {
        return false
      }
      claimed.add(key)
      return true
    })
    if (!agent.models.some((model) => model.id === agent.defaultModelId)) {
      agent.defaultModelId = agent.models[0]?.id ?? agent.defaultModelId
    }
  }
  const visibleAgents = agents.filter((agent) => agent.models.length > 0)

  if (resolved.ok) {
    const { agentId, model } = resolved.value.params
    const agent = visibleAgents.find((candidate) => candidate.id === agentId)
    if (agent) {
      return {
        agents: visibleAgents,
        defaultAgentId: agent.id,
        defaultModelId: agent.models.some((candidate) => candidate.id === model)
          ? model
          : agent.defaultModelId
      }
    }
  }
  const fallback = visibleAgents[0]
  return {
    agents: visibleAgents,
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
        // An unreadable catalog leaves the picker empty; stale seeds stay out of the list.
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
          error: 'Orca 当前没有可用的模型，请检查 Agent 是否已安装、登录并启用'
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
