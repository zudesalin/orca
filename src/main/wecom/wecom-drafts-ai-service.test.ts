import { homedir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { listCommitMessageAgentCapabilities } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import { buildWecomDraftSuggestionPrompt, sanitizeWecomSuggestion } from './wecom-drafts-ai-prompt'
import {
  buildWecomDraftAiCatalog,
  createWecomDraftsAiService,
  type WecomDraftsAiServiceDeps
} from './wecom-drafts-ai-service'

function createService(overrides: Partial<Parameters<typeof createWecomDraftsAiService>[0]> = {}) {
  return createWecomDraftsAiService({
    getSettings: () => ({}),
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
  it('lists commit-message agents with their models and drops disabled agents', () => {
    const catalog = buildWecomDraftAiCatalog({})
    const claude = catalog.agents.find((agent) => agent.id === 'claude')
    expect(claude?.models.map((model) => model.id)).toEqual(['haiku', 'sonnet', 'opus'])
    expect(claude?.defaultModelId).toBe('sonnet')
    expect(catalog.agents.some((agent) => agent.id === 'codex')).toBe(true)
    expect(
      catalog.agents
        .find((agent) => agent.id === catalog.defaultAgentId)
        ?.models.map((model) => model.id)
    ).toContain(catalog.defaultModelId)

    const filtered = buildWecomDraftAiCatalog({ disabledTuiAgents: ['claude'] })
    expect(filtered.agents.some((agent) => agent.id === 'claude')).toBe(false)
    expect(filtered.defaultAgentId).not.toBe('claude')
  })

  it('uses the main chat model catalogs verbatim and drops models a static agent cannot run', () => {
    const catalog = buildWecomDraftAiCatalog(
      {},
      {
        codex: {
          models: [
            { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
            { id: 'qwen4-local/qwen4-uncensored', label: 'qwen4-uncensored · Qwen4 local' }
          ],
          defaultModelId: 'newapi/deepseek-v4.1-flash'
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
    expect(catalog.agents.find((agent) => agent.id === 'codex')).toMatchObject({
      defaultModelId: 'newapi/deepseek-v4.1-flash',
      models: [
        { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
        { id: 'qwen4-local/qwen4-uncensored', label: 'qwen4-uncensored · Qwen4 local' }
      ]
    })
    expect(catalog.agents.find((agent) => agent.id === 'claude')).toMatchObject({
      defaultModelId: 'claw',
      models: [{ id: 'claw', label: 'Claw', description: 'via magpie' }]
    })
    expect(
      catalog.agents.find((agent) => agent.id === 'grok')?.models.map((model) => model.id)
    ).toEqual(['grok-4.6', 'magpie/newapi/deepseek-v4.1-flash'])
    expect(catalog.agents.some((agent) => agent.id === 'dsh')).toBe(false)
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
      error: '没有可用的 AI Agent，请先在 Orca 设置里启用一个 Agent'
    })
    expect(await empty.listCatalog()).toEqual({
      ok: true,
      data: { agents: [], defaultAgentId: null, defaultModelId: null }
    })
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
        models: [{ id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }],
        defaultModelId: 'newapi/deepseek-v4.1-flash'
      },
      grok: {
        models: [
          { id: 'magpie/newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }
        ],
        defaultModelId: 'magpie/newapi/deepseek-v4.1-flash'
      }
    }))
    const service = createService({ getMainChatModelCatalogs, runGeneration })

    const catalog = await service.listCatalog()
    expect(catalog.ok).toBe(true)
    if (catalog.ok) {
      expect(catalog.data.agents.find((agent) => agent.id === 'codex')?.models).toEqual([
        { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }
      ])
      expect(catalog.data.agents.find((agent) => agent.id === 'grok')?.defaultModelId).toBe(
        'magpie/newapi/deepseek-v4.1-flash'
      )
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
      model: 'magpie/newapi/deepseek-v4.1-flash'
    })
    expect(grok).toMatchObject({ ok: true, data: { agentId: 'grok', agentLabel: 'Grok' } })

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
