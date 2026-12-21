import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  orderPairingDirectEndpoints,
  PAIRING_DIRECT_TIER_TIMEOUT_MS,
  planDirectPairingStages
} from './pairing-direct-candidate'
import {
  PairingStageTimeoutError,
  racePairingCandidates,
  type PairingCandidate
} from './pairing-candidate-race'
import type { connect } from '../transport/rpc/direct-rpc-connect'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

vi.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => new Uint8Array(length).fill(7),
  getRandomValues: <T extends Uint8Array>(array: T): T => array.fill(7)
}))

function hangingClient() {
  return {
    sendRequest: vi.fn(() => new Promise<never>(() => {})),
    close: vi.fn()
  }
}

function failingClient() {
  return {
    sendRequest: vi.fn(async () => {
      throw new Error('unreachable')
    }),
    close: vi.fn()
  }
}

function answeringClient() {
  return {
    sendRequest: vi.fn(async (): Promise<RpcResponse> => ({
      id: 'status-1',
      ok: true,
      result: { machineName: 'desk' }
    })),
    close: vi.fn()
  }
}

describe('pairing direct tier ordering', () => {
  it('orders LAN endpoints before Tailscale and dedupes the primary endpoint', () => {
    expect(
      orderPairingDirectEndpoints({
        endpoint: 'ws://100.74.1.2:6768',
        directEndpoints: [
          'ws://100.74.1.2:6768',
          'ws://192.168.1.20:6768',
          'ws://192.168.1.20:6768',
          'ws://100.80.3.4:6768'
        ]
      })
    ).toEqual(['ws://192.168.1.20:6768', 'ws://100.74.1.2:6768', 'ws://100.80.3.4:6768'])
  })

  it('plans LAN (3s) then Tailscale (5s) stages and keeps Relay loopback only as last resort', () => {
    const track = vi.fn()
    const plan = planDirectPairingStages({
      offer: {
        endpoint: 'ws://192.168.1.20:6768',
        directEndpoints: ['ws://192.168.1.20:6768', 'ws://100.74.1.2:6768'],
        deviceToken: 'token',
        publicKeyB64: 'key'
      },
      relayOffer: true,
      connect: vi.fn() as unknown as typeof connect,
      options: {},
      track
    })
    expect(plan.stages.map((stage) => [stage.tier, stage.timeoutMs, stage.endpoints])).toEqual([
      ['lan', PAIRING_DIRECT_TIER_TIMEOUT_MS.lan, ['ws://192.168.1.20:6768']],
      ['tailscale', PAIRING_DIRECT_TIER_TIMEOUT_MS.tailscale, ['ws://100.74.1.2:6768']]
    ])
    expect(PAIRING_DIRECT_TIER_TIMEOUT_MS).toEqual({ lan: 3_000, tailscale: 5_000 })
    expect(plan.lastResort).toBeNull()

    const loopbackOnly = planDirectPairingStages({
      offer: { endpoint: 'ws://127.0.0.1:6768', deviceToken: 'token', publicKeyB64: 'key' },
      relayOffer: true,
      connect: vi.fn() as unknown as typeof connect,
      options: {},
      track
    })
    expect(loopbackOnly.stages).toEqual([])
    expect(loopbackOnly.lastResort).not.toBeNull()

    const linkLocal = planDirectPairingStages({
      offer: { endpoint: 'ws://169.254.1.2:6768', deviceToken: 'token', publicKeyB64: 'key' },
      relayOffer: true,
      connect: vi.fn() as unknown as typeof connect,
      options: {},
      track
    })
    expect(linkLocal.stages).toEqual([])
    expect(linkLocal.lastResort).toBeNull()
  })
})

describe('pairing stage timeout', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('rejects after the per-tier timeout and closes hung clients', async () => {
    vi.useFakeTimers()
    const client = hangingClient()
    const candidate: PairingCandidate = { path: 'direct', client, tier: 'lan' }
    const winner = racePairingCandidates([candidate], { timeoutMs: 3_000, tier: 'lan' })
    const assertion = expect(winner).rejects.toBeInstanceOf(PairingStageTimeoutError)
    await vi.advanceTimersByTimeAsync(3_000)
    await assertion
    expect(client.close).toHaveBeenCalledTimes(1)
  })

  it('returns the successful candidate before the tier timeout', async () => {
    vi.useFakeTimers()
    const failing = failingClient()
    const answering = answeringClient()
    const winner = racePairingCandidates(
      [
        { path: 'direct', client: failing, tier: 'lan' },
        { path: 'direct', client: answering, tier: 'lan', endpoint: 'ws://192.168.1.20:6768' }
      ],
      { timeoutMs: 3_000, tier: 'lan' }
    )
    await vi.advanceTimersByTimeAsync(0)
    await expect(winner).resolves.toMatchObject({
      path: 'direct',
      endpoint: 'ws://192.168.1.20:6768'
    })
    expect(failing.close).toHaveBeenCalled()
  })
})
