import { describe, expect, it } from 'vitest'
import {
  classifyAgentModelUnavailable,
  type AgentModelUnavailable
} from './agent-model-unavailable'

const MAGPIE_OFF =
  "provider 404: qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served; switch it on again in Magpie's Providers to use it"

describe('classifyAgentModelUnavailable', () => {
  it('keeps the provider refusal that names a switched-off provider', () => {
    expect(classifyAgentModelUnavailable(`  ${MAGPIE_OFF}  `)).toEqual({
      cause: 'providerOff',
      detail: MAGPIE_OFF
    } satisfies AgentModelUnavailable)
  })

  it('treats an opaque unknown model id as no actionable detail', () => {
    for (const text of ['unknown model id', 'Unknown model ID.', 'invalid model id']) {
      expect(classifyAgentModelUnavailable(text)).toEqual({ cause: 'modelNotFound' })
    }
  })

  it('keeps a model-not-found refusal that names the model', () => {
    const text = 'The model gpt-9 does not exist for this account.'
    expect(classifyAgentModelUnavailable(text)).toEqual({
      cause: 'modelNotFound',
      detail: text
    })
  })

  it('leaves account, capacity and unrelated errors to the provider failure path', () => {
    for (const text of [
      'You exceeded your current quota',
      '429 Too Many Requests: rate limit exceeded',
      'Invalid API key: provider 401',
      'authentication failed',
      'internal server error'
    ]) {
      expect(classifyAgentModelUnavailable(text)).toBeUndefined()
    }
  })
})
