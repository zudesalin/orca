import type { WecomDraftAiCatalog } from '../../../../shared/wecom/wecom-drafts-contract'

export const SAMPLE_AI_CATALOG: WecomDraftAiCatalog = {
  agents: [
    {
      id: 'codex',
      label: 'Codex',
      defaultModelId: 'newapi/deepseek-v4.1-flash',
      models: [
        { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
        { id: 'newapi/deepseek-v4-pro', label: 'DeepSeek V4 Pro · newapi' },
        { id: 'newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' }
      ]
    },
    {
      id: 'claude',
      label: 'Claude',
      defaultModelId: 'claw',
      models: [
        { id: 'claw', label: 'Claw' },
        { id: 'sonnet', label: 'Sonnet' },
        { id: 'opus', label: 'Opus' }
      ]
    },
    {
      id: 'grok',
      label: 'Grok',
      defaultModelId: 'grok-4.6',
      models: [
        { id: 'grok-4.6', label: 'Grok 4.6' },
        { id: 'grok-4.5', label: 'Grok 4.5' }
      ]
    }
  ],
  defaultAgentId: 'codex',
  defaultModelId: 'newapi/deepseek-v4.1-flash'
}

export const EMPTY_AI_CATALOG: WecomDraftAiCatalog = {
  agents: [],
  defaultAgentId: null,
  defaultModelId: null
}

export const DEFAULT_MODEL_REF = { agentId: 'codex', modelId: 'newapi/deepseek-v4.1-flash' }
