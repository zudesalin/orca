import { homedir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { listCommitMessageAgentCapabilities } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import { getDefaultSourceControlAiSettings } from '../../shared/source-control/ai/settings/source-control-ai-settings'
import { buildWecomDraftSuggestionPrompt, sanitizeWecomSuggestion } from './wecom-drafts-ai-prompt'
import {
  buildWecomDraftAiCatalog,
  createWecomDraftsAiService,
  type WecomDraftsAiServiceDeps,
  type WecomMainChatModelCatalogs
} from './wecom-drafts-ai-service'

const EMPTY_MODELS_ERROR = 'Orca 当前没有可用的模型，请检查 Agent 是否已安装、登录并启用'

const MAIN_CHAT_CATALOGS: WecomMainChatModelCatalogs = {
  claude: {
    models: [
      { id: 'haiku', label: 'Haiku' },
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus', label: 'Opus' }
    ],
    defaultModelId: 'sonnet'
  }
}

function withResolvedAgent(agentId: 'claude' | 'codex' | 'grok', model: string | undefined) {
  return {
    sourceControlAi: {
      ...getDefaultSourceControlAiSettings(),
      agentId,
      selectedModelByAgent: model ? { [agentId]: model } : {}
    }
  }
}

function createService(overrides: Partial<Parameters<typeof createWecomDraftsAiService>[0]> = {}) {
  return createWecomDraftsAiService({
    getSettings: () => ({}),
    getMainChatModelCatalogs: async () => MAIN_CHAT_CATALOGS,
    prepareEnv: async () => ({ ok: true, env: { PATH: 'C:\\bin' } }),
    runGeneration: async () => ({ success: true, rawOutput: '好的，马上处理。' }),
    ...overrides
  })
}

const VALID_ARGS = {
  senderName: '张三',
  messages: [{ receivedAt: '2026-12-03T09:12:00+08:00', text: '周报呢' }],
  presetName: '简短口语',
  presetInstruction: '一两句话，口语化',
  currentDraft: '马上发你',
  agentId: 'claude',
  model: 'haiku'
}

describe('buildWecomDraftAiCatalog', () => {
  it('shows only agents and models the main chat can read, dropping non-chat rows and unsupported statics', () => {
    const catalog = buildWecomDraftAiCatalog(
      {},
      {
        codex: {
          models: [
            { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
            { id: 'newapi/deepseek-search', label: 'deepseek-search · newapi' },
            { id: 'newapi/web-search', label: 'web-search · newapi' },
            { id: 'newapi/wan3.0-video', label: 'wan3.0-video · newapi' },
            { id: 'newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' }
          ],
          defaultModelId: 'newapi/Indus_G6.3-astra'
        },
        claude: {
          models: [{ id: 'claw', label: 'Claw', description: 'via magpie' }],
          defaultModelId: 'claw'
        },
        grok: {
          models: [
            { id: 'grok-4.6', label: 'Grok 4.6' },
            { id: 'magpie/newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }
          ],
          defaultModelId: 'magpie/newapi/deepseek-v4.1-flash'
        },
        dsh: {
          models: [{ id: '["deepseek-official","deepseek-v4-flash"]', label: 'deepseek-v4-flash' }],
          defaultModelId: '["deepseek-official","deepseek-v4-flash"]'
        }
      }
    )
    expect(catalog.agents.map((agent) => agent.id)).toEqual(['claude', 'codex', 'grok'])
    expect(catalog.agents.find((agent) => agent.id === 'codex')).toMatchObject({
      defaultModelId: 'newapi/Indus_G6.3-astra',
      models: [
        { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
        { id: 'newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' }
      ]
    })
    expect(catalog.agents.find((agent) => agent.id === 'claude')).toMatchObject({
      defaultModelId: 'claw',
      models: [{ id: 'claw', label: 'Claw', description: 'via magpie' }]
    })
    expect(catalog.agents.find((agent) => agent.id === 'grok')).toMatchObject({
      defaultModelId: 'grok-4.6',
      models: [{ id: 'grok-4.6', label: 'Grok 4.6' }]
    })
    expect(catalog.agents.some((agent) => agent.id === 'dsh')).toBe(false)
    expect(catalog.agents.some((agent) => agent.id === 'opencode')).toBe(false)
    expect(catalog.defaultAgentId).toBe('claude')
    expect(catalog.defaultModelId).toBe('claw')
  })

  it('returns an empty catalog when no main chat models are readable and omits disabled agents', () => {
    expect(buildWecomDraftAiCatalog({})).toEqual({
      agents: [],
      defaultAgentId: null,
      defaultModelId: null
    })

    const filtered = buildWecomDraftAiCatalog(
      { disabledTuiAgents: ['claude'] },
      {
        claude: { models: [{ id: 'claw', label: 'Claw' }], defaultModelId: 'claw' },
        codex: {
          models: [{ id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }],
          defaultModelId: 'newapi/deepseek-v4.1-flash'
        }
      }
    )
    expect(filtered.agents.map((agent) => agent.id)).toEqual(['codex'])
    expect(filtered.defaultAgentId).toBe('codex')
    expect(filtered.defaultModelId).toBe('newapi/deepseek-v4.1-flash')
  })

  it('keeps DeepSeek V4.1 Flash selectable and prefers the configured agent for shared models', () => {
    const catalogs: WecomMainChatModelCatalogs = {
      codex: {
        models: [
          { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
          { id: 'newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' }
        ],
        defaultModelId: 'newapi/Indus_G6.3-astra'
      },
      grok: {
        models: [
          { id: 'magpie/newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
          { id: 'magpie/newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' },
          { id: 'grok-4.6', label: 'Grok 4.6' }
        ],
        defaultModelId: 'magpie/newapi/deepseek-v4.1-flash'
      }
    }

    const codex = buildWecomDraftAiCatalog(
      withResolvedAgent('codex', 'newapi/deepseek-v4.1-flash'),
      catalogs
    )
    expect(codex.defaultAgentId).toBe('codex')
    expect(codex.defaultModelId).toBe('newapi/deepseek-v4.1-flash')
    expect(
      codex.agents.find((agent) => agent.id === 'codex')?.models.map((model) => model.id)
    ).toEqual(['newapi/deepseek-v4.1-flash', 'newapi/Indus_G6.3-astra'])
    expect(codex.agents.find((agent) => agent.id === 'grok')?.models).toEqual([
      { id: 'grok-4.6', label: 'Grok 4.6' }
    ])

    const grok = buildWecomDraftAiCatalog(withResolvedAgent('grok', undefined), catalogs)
    expect(grok.defaultAgentId).toBe('grok')
    expect(grok.defaultModelId).toBe('magpie/newapi/deepseek-v4.1-flash')
    expect(
      grok.agents.find((agent) => agent.id === 'grok')?.models.map((model) => model.id)
    ).toEqual(['magpie/newapi/deepseek-v4.1-flash', 'magpie/newapi/Indus_G6.3-astra', 'grok-4.6'])
    expect(grok.agents.some((agent) => agent.id === 'codex')).toBe(false)
    const deepseek = grok.agents
      .flatMap((agent) => agent.models)
      .filter((model) => model.label === 'DeepSeek V4.1 Flash · newapi')
    expect(deepseek).toHaveLength(1)
  })
})

describe('buildWecomDraftSuggestionPrompt', () => {
  it('carries the preset style, counterpart, messages and current draft', () => {
    const empty = buildWecomDraftSuggestionPrompt({
      senderName: '张三',
      messages: [
        { receivedAt: '2026-12-03T09:12:00+08:00', text: '周报呢' },
        { receivedAt: '2026-12-03T09:13:00+08:00', text: '急用' }
      ],
      presetName: '简短口语',
      presetInstruction: '一两句话，口语化',
      currentDraft: ''
    })
    expect(empty).toContain('【对方联系人】\n张三')
    expect(empty).toContain('【回复风格】简短口语\n一两句话，口语化')
    expect(empty).toContain('<messages>\n周报呢\n---\n急用\n</messages>')
    expect(empty).toContain('【当前草稿】（空）')
    expect(empty.endsWith('请直接输出回复正文：')).toBe(true)

    const withDraft = buildWecomDraftSuggestionPrompt({
      senderName: '张三',
      messages: [{ receivedAt: '2026-12-03T09:12:00+08:00', text: '周报呢' }],
      presetName: '简短口语',
      presetInstruction: '一两句话，口语化',
      currentDraft: '马上发你'
    })
    expect(withDraft).toContain('<current_draft>\n马上发你\n</current_draft>')
    expect(withDraft).not.toContain('【当前草稿】（空）')
  })
})

describe('sanitizeWecomSuggestion', () => {
  it('strips code fences, reply labels and wrapping quotes', () => {
    expect(sanitizeWecomSuggestion('```\n好的，我马上处理。\n```')).toBe('好的，我马上处理。')
    expect(sanitizeWecomSuggestion('回复：好的')).toBe('好的')
    expect(sanitizeWecomSuggestion('“收到，谢谢”')).toBe('收到，谢谢')
    expect(sanitizeWecomSuggestion('```text\n回复：“好的，马上到。”\n```')).toBe('好的，马上到。')
    expect(sanitizeWecomSuggestion('   \n```\n\n```  ')).toBe('')
  })
})

describe('wecom draft AI suggestion', () => {
  it('rejects malformed requests, missing presets, unknown models and the empty catalog without generating', async () => {
    const runGeneration = vi.fn(async () => ({ success: true as const, rawOutput: 'x' }))
    const service = createService({ runGeneration })
    expect(await service.suggest(null)).toMatchObject({ ok: false, code: 'invalid-input' })
    expect(await service.suggest({ ...VALID_ARGS, presetInstruction: '   ' })).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '请先填写回复预设的提示词'
    })
    expect(
      await service.suggest({ ...VALID_ARGS, agentId: 'claude', model: 'gpt-5.6-terra' })
    ).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '所选模型不可用，请重新选择模型'
    })
    expect(await service.suggest({ ...VALID_ARGS, agentId: 'missing-agent' })).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '所选模型不可用，请重新选择模型'
    })
    expect(runGeneration).not.toHaveBeenCalled()

    const allDisabled = listCommitMessageAgentCapabilities('commitMessage').map(
      (capability) => capability.id
    )
    const empty = createService({
      getSettings: () => ({ disabledTuiAgents: allDisabled }),
      runGeneration
    })
    expect(await empty.suggest(VALID_ARGS)).toEqual({
      ok: false,
      code: 'ai-unavailable',
      error: EMPTY_MODELS_ERROR
    })
    expect(await empty.listCatalog()).toEqual({
      ok: true,
      data: { agents: [], defaultAgentId: null, defaultModelId: null }
    })
    expect(runGeneration).not.toHaveBeenCalled()
  })

  it('treats an empty or failed main chat catalog read as an empty catalog', async () => {
    const runGeneration = vi.fn(async () => ({ success: true as const, rawOutput: 'x' }))
    const empty = createService({
      getMainChatModelCatalogs: async () => ({}),
      runGeneration
    })
    const failing = createService({
      getMainChatModelCatalogs: async () => {
        throw new Error('catalog unavailable')
      },
      runGeneration
    })
    for (const service of [empty, failing]) {
      expect(await service.listCatalog()).toEqual({
        ok: true,
        data: { agents: [], defaultAgentId: null, defaultModelId: null }
      })
      expect(await service.suggest(VALID_ARGS)).toEqual({
        ok: false,
        code: 'ai-unavailable',
        error: EMPTY_MODELS_ERROR
      })
    }
    expect(runGeneration).not.toHaveBeenCalled()
  })

  it('generates with the chosen agent, model, override and preset, then sanitizes the answer', async () => {
    type RunGeneration = NonNullable<WecomDraftsAiServiceDeps['runGeneration']>
    type PrepareEnv = NonNullable<WecomDraftsAiServiceDeps['prepareEnv']>
    const runGeneration = vi.fn(async (_input: Parameters<RunGeneration>[0]) => ({
      success: true as const,
      rawOutput: '```\n回复：“好的，我马上处理。”\n```'
    }))
    const prepareEnv = vi.fn(
      async (_agentId: Parameters<PrepareEnv>[0], _resolvers?: Parameters<PrepareEnv>[1]) => ({
        ok: true as const,
        env: { WECOM_TEST: '1' }
      })
    )
    const service = createService({
      getSettings: () => ({ agentCmdOverrides: { claude: ' claude --profile work ' } }),
      prepareEnv,
      runGeneration
    })

    const result = await service.suggest(VALID_ARGS)

    expect(result).toMatchObject({
      ok: true,
      data: {
        text: '好的，我马上处理。',
        agentId: 'claude',
        agentLabel: 'Claude',
        model: 'haiku'
      }
    })
    expect(prepareEnv).toHaveBeenCalledWith('claude', undefined)
    expect(runGeneration).toHaveBeenCalledTimes(1)
    const request = runGeneration.mock.calls[0]?.[0]
    expect(request?.params).toEqual({
      agentId: 'claude',
      model: 'haiku',
      agentCommandOverride: 'claude --profile work'
    })
    expect(request?.operation).toBe('dictation-cleanup')
    expect(request?.target).toEqual({ kind: 'local', cwd: homedir(), env: { WECOM_TEST: '1' } })
    expect(request?.prompt).toContain('【回复风格】简短口语\n一两句话，口语化')
    expect(request?.prompt).toContain('<messages>\n周报呢\n</messages>')
    expect(request?.prompt).toContain('<current_draft>\n马上发你\n</current_draft>')
  })

  it('lists and runs models from the main chat catalog, forwarding the selected model', async () => {
    type RunGeneration = NonNullable<WecomDraftsAiServiceDeps['runGeneration']>
    const runGeneration = vi.fn(async (_input: Parameters<RunGeneration>[0]) => ({
      success: true as const,
      rawOutput: '收到'
    }))
    const getMainChatModelCatalogs = vi.fn(async () => ({
      codex: {
        models: [
          { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
          { id: 'newapi/deepseek-search', label: 'deepseek-search · newapi' }
        ],
        defaultModelId: 'newapi/deepseek-v4.1-flash'
      },
      grok: {
        models: [
          { id: 'magpie/newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
          { id: 'grok-4.6', label: 'Grok 4.6' }
        ],
        defaultModelId: 'magpie/newapi/deepseek-v4.1-flash'
      }
    }))
    const service = createService({ getMainChatModelCatalogs, runGeneration })

    const catalog = await service.listCatalog()
    expect(catalog.ok).toBe(true)
    if (catalog.ok) {
      expect(catalog.data).toMatchObject({
        defaultAgentId: 'codex',
        defaultModelId: 'newapi/deepseek-v4.1-flash'
      })
      expect(catalog.data.agents.find((agent) => agent.id === 'codex')?.models).toEqual([
        { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }
      ])
      expect(catalog.data.agents.find((agent) => agent.id === 'grok')).toEqual({
        id: 'grok',
        label: 'Grok',
        defaultModelId: 'grok-4.6',
        models: [{ id: 'grok-4.6', label: 'Grok 4.6' }]
      })
      expect(
        catalog.data.agents.flatMap((agent) => agent.models).map((model) => model.label)
      ).not.toContain('deepseek-search · newapi')
    }
    await service.listCatalog()
    expect(getMainChatModelCatalogs).toHaveBeenCalled()

    const codex = await service.suggest({
      ...VALID_ARGS,
      agentId: 'codex',
      model: 'newapi/deepseek-v4.1-flash'
    })
    expect(codex).toMatchObject({
      ok: true,
      data: { agentId: 'codex', agentLabel: 'Codex', model: 'newapi/deepseek-v4.1-flash' }
    })
    expect(runGeneration.mock.calls[0]?.[0]?.params).toMatchObject({
      agentId: 'codex',
      model: 'newapi/deepseek-v4.1-flash'
    })

    const grok = await service.suggest({
      ...VALID_ARGS,
      agentId: 'grok',
      model: 'grok-4.6'
    })
    expect(grok).toMatchObject({ ok: true, data: { agentId: 'grok', agentLabel: 'Grok' } })
    expect(runGeneration.mock.calls[1]?.[0]?.params).toMatchObject({
      agentId: 'grok',
      model: 'grok-4.6'
    })

    const unavailable = await service.suggest({
      ...VALID_ARGS,
      agentId: 'codex',
      model: 'gpt-5.6-terra'
    })
    expect(unavailable).toEqual({
      ok: false,
      code: 'invalid-input',
      error: '所选模型不可用，请重新选择模型'
    })
  })

  it('reports environment, agent and empty-answer failures instead of returning an empty reply', async () => {
    const prepareFailed = createService({
      prepareEnv: async () => ({
        ok: false,
        error: '缺少登录凭据',
        errorCode: 'agentAccountMissing'
      })
    })
    expect(await prepareFailed.suggest(VALID_ARGS)).toEqual({
      ok: false,
      code: 'ai-unavailable',
      error: '缺少登录凭据'
    })

    const runFailed = createService({
      runGeneration: async () => ({
        success: false,
        error: 'CLI 退出码 1',
        errorCode: 'agentExited'
      })
    })
    expect(await runFailed.suggest(VALID_ARGS)).toEqual({
      ok: false,
      code: 'ai-failed',
      error: 'CLI 退出码 1'
    })

    const emptyAnswer = createService({
      runGeneration: async () => ({ success: true, rawOutput: '  ```\n\n```  ' })
    })
    expect(await emptyAnswer.suggest(VALID_ARGS)).toEqual({
      ok: false,
      code: 'ai-failed',
      error: 'AI 没有返回可用的回复内容，请重试或换一个模型'
    })

    const throws = createService({
      runGeneration: async () => {
        throw new Error('spawn 失败')
      }
    })
    expect(await throws.suggest(VALID_ARGS)).toEqual({
      ok: false,
      code: 'ai-failed',
      error: 'spawn 失败'
    })
  })
})
