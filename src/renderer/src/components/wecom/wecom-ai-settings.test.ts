import { describe, expect, it } from 'vitest'
import type { WecomDraftAiCatalog } from '../../../../shared/wecom/wecom-drafts-contract'
import {
  defaultWecomReplyPresets,
  loadSelectedWecomModel,
  loadSelectedWecomPresetId,
  loadWecomReplyPresets,
  parseWecomModelKey,
  resolveWecomModelSelection,
  saveSelectedWecomModel,
  saveSelectedWecomPresetId,
  saveWecomReplyPresets,
  sanitizeWecomReplyPresets,
  wecomModelKey,
  type WecomReplyPreset
} from './wecom-ai-settings'

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key: string): string | null => data.get(key) ?? null,
    setItem: (key: string, value: string): void => {
      data.set(key, value)
    }
  }
}

describe('wecom AI settings persistence', () => {
  it('round-trips presets, the chosen preset and the chosen model through storage', () => {
    const storage = memoryStorage()
    const presets: WecomReplyPreset[] = [
      { id: 'p1', name: '简短', instruction: '一两句话' },
      { id: 'p2', name: '正式', instruction: '正式礼貌' }
    ]
    saveWecomReplyPresets(presets, storage)
    saveSelectedWecomPresetId('p2', storage)
    saveSelectedWecomModel({ agentId: 'claude', modelId: 'haiku' }, storage)

    expect(loadWecomReplyPresets(storage)).toEqual(presets)
    expect(loadSelectedWecomPresetId(presets, storage)).toBe('p2')
    expect(loadSelectedWecomModel(storage)).toEqual({ agentId: 'claude', modelId: 'haiku' })
  })

  it('falls back to defaults for corrupt, empty or stale stored values', () => {
    const emptyPresets = memoryStorage()
    saveWecomReplyPresets([], emptyPresets)
    expect(loadWecomReplyPresets(emptyPresets)).toEqual(defaultWecomReplyPresets())

    const brokenPresets = memoryStorage()
    saveWecomReplyPresets([{ id: 'x', name: 'X', instruction: 'Y' }], brokenPresets)
    const presetsKey = [...brokenPresets.data.keys()][0]
    brokenPresets.setItem(presetsKey, '{not json')
    expect(loadWecomReplyPresets(brokenPresets)).toEqual(defaultWecomReplyPresets())

    const stalePreset = memoryStorage()
    saveSelectedWecomPresetId('gone', stalePreset)
    expect(loadSelectedWecomPresetId(defaultWecomReplyPresets(), stalePreset)).toBe('default')

    const brokenModel = memoryStorage()
    saveSelectedWecomModel({ agentId: 'claude', modelId: 'haiku' }, brokenModel)
    const modelKey = [...brokenModel.data.keys()][0]
    brokenModel.setItem(modelKey, '{"agentId":""}')
    expect(loadSelectedWecomModel(brokenModel)).toBeNull()
  })

  it('drops malformed presets and duplicate ids when sanitizing', () => {
    expect(
      sanitizeWecomReplyPresets([
        { id: 'ok', name: '短', instruction: '风格' },
        { id: 'ok', name: '重复编号', instruction: '丢掉' },
        { id: '', name: '空编号', instruction: '丢掉' },
        { id: 'blank-name', name: '  ', instruction: '丢掉' },
        null
      ])
    ).toEqual([{ id: 'ok', name: '短', instruction: '风格' }])
  })

  it('resolves the saved model only while the catalog offers it, otherwise the catalog default', () => {
    const catalog: WecomDraftAiCatalog = {
      agents: [
        {
          id: 'a',
          label: 'A',
          defaultModelId: 'a2',
          models: [
            { id: 'a1', label: 'A1' },
            { id: 'a2', label: 'A2' }
          ]
        },
        { id: 'b', label: 'B', defaultModelId: 'b1', models: [{ id: 'b1', label: 'B1' }] }
      ],
      defaultAgentId: 'b',
      defaultModelId: 'b1'
    }
    expect(wecomModelKey({ agentId: 'a', modelId: 'a1' })).toBe('a::a1')
    expect(parseWecomModelKey('a::a1')).toEqual({ agentId: 'a', modelId: 'a1' })
    expect(parseWecomModelKey('nonsense')).toBeNull()
    expect(resolveWecomModelSelection(catalog, { agentId: 'a', modelId: 'a1' })).toEqual({
      agent: catalog.agents[0],
      model: catalog.agents[0].models[0]
    })
    expect(resolveWecomModelSelection(catalog, { agentId: 'a', modelId: 'gone' })).toEqual({
      agent: catalog.agents[1],
      model: catalog.agents[1].models[0]
    })
    expect(
      resolveWecomModelSelection({ agents: [], defaultAgentId: null, defaultModelId: null }, null)
    ).toBeNull()
  })
})
