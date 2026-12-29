import { describe, expect, it, vi } from 'vitest'
import type { AgentModelCatalogReadParams } from '../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentSessionModelCatalogResult } from '../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionUnavailable } from '../../shared/agent-session/failures/agent-session-availability'
import {
  readWecomMainChatModelCatalogs,
  type WecomModelCatalogRuntime
} from './wecom-main-chat-models'

function pickerModel(
  id: string,
  label: string,
  extra: Partial<AgentSessionModelOption> = {}
): AgentSessionModelOption {
  return { id, label, isDefault: false, efforts: [], ...extra }
}

function listed(
  models: AgentSessionModelOption[],
  extra: { unavailable?: AgentSessionUnavailable } = {}
): AgentSessionModelCatalogResult {
  return { origin: 'probe', models, fetchedAt: 1_798_000_000_000, ...extra }
}

function fakeRuntime(results: Record<string, AgentSessionModelCatalogResult | Error>) {
  const calls: AgentModelCatalogReadParams[] = []
  const read = vi.fn(
    async (params: AgentModelCatalogReadParams): Promise<AgentSessionModelCatalogResult> => {
      calls.push(params)
      const result = results[params.agent]
      if (result instanceof Error) {
        throw result
      }
      return result ?? { origin: 'unknown' }
    }
  )
  const runtime: WecomModelCatalogRuntime = {
    parts: { chatHost: { structuredAgentModelCatalog: async () => ({ read }) } }
  }
  return { runtime, calls, read }
}

describe('readWecomMainChatModelCatalogs', () => {
  it('reads the live picker catalogs, drops non-chat rows and agents the host cannot read', async () => {
    const { runtime, calls, read } = fakeRuntime({
      codex: listed([
        pickerModel('newapi/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash · newapi'),
        pickerModel('newapi/deepseek-search', 'deepseek-search · newapi'),
        pickerModel('newapi/web-search', 'web-search · newapi'),
        pickerModel('newapi/wan3.0-video', 'wan3.0-video · newapi'),
        pickerModel('newapi/Indus_G6.3-astra', 'Indus_G6.3-astra · newapi', { isDefault: true }),
        pickerModel('newapi/Indus_G6.3-astra', 'duplicate id')
      ]),
      grok: listed([
        pickerModel('magpie/newapi/web-search', 'web-search · newapi'),
        pickerModel('grok-4.6', 'Grok 4.6')
      ]),
      claude: listed([
        pickerModel('claw', 'Claw', { isDefault: true }),
        pickerModel('sonnet', 'Sonnet')
      ]),
      opencode: listed([], { unavailable: { reason: 'cliMissing' } }),
      dsh: listed([pickerModel('["deepseek-official","deepseek-v4-flash"]', 'deepseek-v4-flash')])
    })

    const catalogs = await readWecomMainChatModelCatalogs(
      ['codex', 'grok', 'claude', 'opencode', 'dsh', 'unknown-agent'],
      runtime
    )

    expect(read).toHaveBeenCalledTimes(6)
    for (const params of calls) {
      expect(params).toMatchObject({ waitForListing: true, progress: false })
      expect(typeof params.deadline).toBe('number')
    }
    expect(calls.every((params) => params.deadline === calls[0]?.deadline)).toBe(true)

    expect(catalogs).toEqual({
      codex: {
        models: [
          { id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' },
          { id: 'newapi/Indus_G6.3-astra', label: 'Indus_G6.3-astra · newapi' }
        ],
        defaultModelId: 'newapi/Indus_G6.3-astra'
      },
      grok: {
        models: [{ id: 'grok-4.6', label: 'Grok 4.6' }],
        defaultModelId: 'grok-4.6'
      },
      claude: {
        models: [
          { id: 'claw', label: 'Claw' },
          { id: 'sonnet', label: 'Sonnet' }
        ],
        defaultModelId: 'claw'
      },
      dsh: {
        models: [{ id: '["deepseek-official","deepseek-v4-flash"]', label: 'deepseek-v4-flash' }],
        defaultModelId: '["deepseek-official","deepseek-v4-flash"]'
      }
    })
  })

  it('keeps a cached listing while a refresh is pending, and drops unavailable or unknown agents', async () => {
    const { runtime } = fakeRuntime({
      codex: {
        origin: 'probe',
        fetchedAt: 1_790_000_000_000,
        waitExpired: true,
        models: [pickerModel('newapi/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash · newapi')]
      },
      claude: { origin: 'unknown' },
      grok: listed([pickerModel('grok-4.6', 'Grok 4.6')], {
        unavailable: { reason: 'notSignedIn' }
      }),
      opencode: new Error('probe crashed')
    })

    const catalogs = await readWecomMainChatModelCatalogs(
      ['codex', 'claude', 'grok', 'opencode'],
      runtime
    )

    expect(Object.keys(catalogs)).toEqual(['codex'])
    expect(catalogs.codex).toEqual({
      models: [{ id: 'newapi/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash · newapi' }],
      defaultModelId: 'newapi/deepseek-v4.1-flash'
    })
  })

  it('returns no catalogs without a runtime catalog service', async () => {
    expect(await readWecomMainChatModelCatalogs(['codex'])).toEqual({})
    expect(
      await readWecomMainChatModelCatalogs(['codex'], {
        parts: { chatHost: { structuredAgentModelCatalog: async () => undefined } }
      })
    ).toEqual({})
  })
})
