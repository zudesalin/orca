import { expect, it } from 'vitest'
import type { AgentModelUnavailable } from '../../../shared/agent-session/options/model-catalog/agent-model-unavailable'
import {
  acpModelUnavailable,
  acpModelUnavailableFact,
  acpPromptRejection
} from './acp-prompt-failure'

const PROVIDER_OFF: AgentModelUnavailable = {
  cause: 'providerOff',
  detail: "qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served"
}

it('keeps the provider-off detail when a later refusal names only an opaque model id', () => {
  expect(acpModelUnavailable('unknown model id', PROVIDER_OFF)).toEqual(PROVIDER_OFF)
  expect(acpModelUnavailable('The model gpt-9 does not exist')).toEqual({
    cause: 'modelNotFound',
    detail: 'The model gpt-9 does not exist'
  })
})

it('rejects a send as modelUnavailable with the provider detail', () => {
  const fact = acpPromptRejection(
    PROVIDER_OFF.detail ?? '',
    false,
    undefined,
    undefined,
    false,
    PROVIDER_OFF
  )
  expect(fact).toEqual({
    kind: 'modelUnavailable',
    detail: { text: PROVIDER_OFF.detail, audience: 'person' }
  })
  expect(acpModelUnavailableFact({ cause: 'modelNotFound' })).toEqual({
    kind: 'modelUnavailable'
  })
})

it('keeps other provider refusals as providerRejected', () => {
  expect(acpPromptRejection('internal error', false, undefined, undefined, false)).toEqual({
    kind: 'providerRejected',
    detail: { text: 'internal error', audience: 'person' }
  })
})
