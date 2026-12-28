import { describe, expect, it } from 'vitest'
import type { AgentSessionOptionCatalog } from '../../../agent-session/options/catalog-providers/agent-session-option-catalog-types'
import type {
  SessionOptionDescriptor,
  SessionOptionSelectChoice
} from '../native-chat-session-options'
import { nativeChatSessionOptionDescriptors } from './native-chat-session-option-snapshot'

const PROVIDER_OFF = {
  cause: 'providerOff' as const,
  detail: "qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served"
}
const NOT_FOUND = { cause: 'modelNotFound' as const }

function modelChoices(models: Parameters<typeof nativeChatSessionOptionDescriptors>[0]['models']) {
  const descriptors = nativeChatSessionOptionDescriptors({
    agent: 'grok',
    catalog: { models: [], modelApply: {} } satisfies AgentSessionOptionCatalog,
    models,
    mode: 'draft',
    modelLabel: 'Model',
    liveTransport: 'agent-session',
    model: {
      currentId: 'qwen4-local/qwen4-uncensored',
      valueSource: 'reported',
      tracked: undefined
    },
    controls: [],
    values: {},
    modelIsCliDefault: false
  })
  const model = descriptors.find((descriptor) => descriptor.id === 'model')
  if (model?.kind.type !== 'select') {
    throw new Error('Expected the model select descriptor')
  }
  return model.kind.choices as SessionOptionSelectChoice[]
}

describe('nativeChatSessionOptionDescriptors model availability', () => {
  it('carries the unavailable marker through to the model choices', () => {
    expect(
      modelChoices([
        {
          id: 'qwen4-local/qwen4-uncensored',
          label: 'Qwen4 Uncensored',
          unavailable: PROVIDER_OFF,
          options: []
        },
        { id: 'glm-5', label: 'GLM 5', unavailable: NOT_FOUND, options: [] },
        { id: 'grok-5', label: 'Grok 5', options: [] }
      ])
    ).toEqual([
      {
        value: 'qwen4-local/qwen4-uncensored',
        label: 'Qwen4 Uncensored',
        unavailable: PROVIDER_OFF
      },
      { value: 'glm-5', label: 'GLM 5', unavailable: NOT_FOUND },
      { value: 'grok-5', label: 'Grok 5' }
    ])
  })

  it('keeps the current unavailable choice listed and changes no selection', () => {
    const descriptor = nativeChatSessionOptionDescriptors({
      agent: 'grok',
      catalog: { models: [], modelApply: {} } satisfies AgentSessionOptionCatalog,
      models: [
        {
          id: 'qwen4-local/qwen4-uncensored',
          label: 'Qwen4 Uncensored',
          unavailable: PROVIDER_OFF,
          options: []
        }
      ],
      mode: 'draft',
      modelLabel: 'Model',
      liveTransport: 'agent-session',
      model: {
        currentId: 'qwen4-local/qwen4-uncensored',
        valueSource: 'reported',
        tracked: undefined
      },
      controls: [],
      values: {},
      modelIsCliDefault: false
    }).find((candidate) => candidate.id === 'model') as SessionOptionDescriptor

    expect(descriptor.kind.type === 'select' && descriptor.kind.currentValue).toBe(
      'qwen4-local/qwen4-uncensored'
    )
    expect(descriptor.kind.type === 'select' && descriptor.kind.choices).toEqual([
      {
        value: 'qwen4-local/qwen4-uncensored',
        label: 'Qwen4 Uncensored',
        unavailable: PROVIDER_OFF
      }
    ])
  })

  it('omits the model descriptor for an empty catalog', () => {
    const descriptors = nativeChatSessionOptionDescriptors({
      agent: 'grok',
      catalog: { models: [], modelApply: {} } satisfies AgentSessionOptionCatalog,
      models: [],
      mode: 'draft',
      modelLabel: 'Model',
      liveTransport: 'agent-session',
      model: {
        currentId: 'qwen4-local/qwen4-uncensored',
        valueSource: 'reported',
        tracked: undefined
      },
      controls: [],
      values: {},
      modelIsCliDefault: false
    })
    expect(descriptors.find((descriptor) => descriptor.id === 'model')).toBeUndefined()
  })
})
