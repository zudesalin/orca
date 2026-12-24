import { expect, it } from 'vitest'
import type { AgentModelUnavailable } from '../../../shared/agent-session/options/model-catalog/agent-model-unavailable'
import {
  EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
  expiresAgentModelListing
} from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { harness } from './agent-model-catalog-account-list-test-support'
import {
  AGENT_MODEL_CATALOG_MODEL_UNAVAILABLE_TTL_MS,
  AgentModelCatalogStore
} from './agent-model-catalog-store'

const PROVIDER_OFF: AgentModelUnavailable = {
  cause: 'providerOff',
  detail: "qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served"
}

function markedHarness() {
  const clock = { now: 1_000_000 }
  const store = new AgentModelCatalogStore({ now: () => clock.now })
  const run = harness('claude', { store })
  return { ...run, clock, store }
}

it('expires the Grok listing on a clock so provider changes are re-listed', () => {
  expect(expiresAgentModelListing('grok')).toBe(true)
})

it('merges a provider refusal into only the marked model of the snapshot', async () => {
  const { service, store } = markedHarness()
  await service.read({ agent: 'claude', waitForListing: true })

  store.markModelUnavailable('claude', 'gpt-b', PROVIDER_OFF)
  const result = await service.read({ agent: 'claude', waitForListing: true })

  expect(result.origin).not.toBe('unknown')
  if (result.origin === 'unknown') {
    return
  }
  expect(result.models.map(({ id, unavailable }) => ({ id, unavailable }))).toEqual([
    { id: 'gpt-a', unavailable: undefined },
    { id: 'gpt-b', unavailable: PROVIDER_OFF },
    { id: 'gpt-c', unavailable: undefined }
  ])
})

it('expires a mark after its TTL and when the agent is expired', () => {
  const { store, clock } = markedHarness()
  store.markModelUnavailable('grok', 'qwen4-local/qwen4-uncensored', PROVIDER_OFF)

  clock.now += AGENT_MODEL_CATALOG_MODEL_UNAVAILABLE_TTL_MS
  expect(store.modelUnavailableFor('grok', 'qwen4-local/qwen4-uncensored')).toBeUndefined()
  expect(store.modelUnavailableFor('codex', 'gpt-6.1-sol')).toBeUndefined()

  store.markModelUnavailable('grok', 'qwen4-local/qwen4-uncensored', PROVIDER_OFF)
  store.expireAgent('grok')
  expect(store.modelUnavailableFor('grok', 'qwen4-local/qwen4-uncensored')).toBeUndefined()
})

it('clears marks for the agent when an explicit relist is requested', async () => {
  const { service, store } = markedHarness()
  await service.read({ agent: 'claude', waitForListing: true })
  store.markModelUnavailable('claude', 'gpt-b', PROVIDER_OFF)
  store.markModelUnavailable('codex', 'gpt-b', PROVIDER_OFF)

  const result = await service.read({ agent: 'claude', waitForListing: true, relist: true })

  expect(result.origin).not.toBe('unknown')
  if (result.origin !== 'unknown') {
    expect(result.models.every((model) => model.unavailable === undefined)).toBe(true)
  }
  // A relist touches its own agent only.
  expect(store.modelUnavailableFor('codex', 'gpt-b')).toEqual(PROVIDER_OFF)
})

it('marks the model and asks for a background refresh when the service records a refusal', async () => {
  const { service, store, clock, runs } = markedHarness()
  await service.read({ agent: 'claude', waitForListing: true })
  const before = runs.length
  clock.now += EXPIRING_AGENT_MODEL_LISTING_TTL_MS

  service.markModelUnavailable({ agent: 'claude', modelId: 'gpt-b', unavailable: PROVIDER_OFF })

  expect(store.modelUnavailableFor('claude', 'gpt-b')).toEqual(PROVIDER_OFF)
  await expect.poll(() => runs.length > before).toBe(true)
  const result = await service.read({ agent: 'claude', waitForListing: true })
  expect(result.origin !== 'unknown' && result.models[1].unavailable).toEqual(PROVIDER_OFF)
})
