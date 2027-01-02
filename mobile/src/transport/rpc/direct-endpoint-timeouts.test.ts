import { describe, expect, it } from 'vitest'
import {
  connectTimeoutMsForEndpoint,
  directEndpointsConnectBudgetMs,
  directEndpointTier,
  orderDirectEndpoints
} from './direct-endpoint-timeouts'
import { hostDirectEndpointCandidates } from '../connection/host-direct-endpoints'
import type { HostProfile } from '../../host-catalog/host-profile'

const lan = 'ws://192.168.1.5:6768'
const otherLan = 'ws://192.168.1.6:6768'
const tailscale = 'ws://100.101.1.2:6768'
const tunnel = 'ws://203.0.113.5:6768'

describe('direct endpoint ordering and timeouts', () => {
  it('classifies LAN, Tailscale and other routes with fast LAN/Tailscale budgets', () => {
    expect(directEndpointTier(lan)).toBe('lan')
    expect(directEndpointTier(tailscale)).toBe('tailscale')
    expect(directEndpointTier(tunnel)).toBe('other')
    expect(connectTimeoutMsForEndpoint(lan)).toBe(3_000)
    expect(connectTimeoutMsForEndpoint(tailscale)).toBe(5_000)
    expect(connectTimeoutMsForEndpoint(tunnel)).toBe(12_000)
    expect(directEndpointsConnectBudgetMs([lan, tailscale, tunnel])).toBe(20_000)
  })

  it('orders LAN before Tailscale before other tunnels, preferring a remembered endpoint within its tier', () => {
    expect(orderDirectEndpoints([tunnel, tailscale, lan])).toEqual([lan, tailscale, tunnel])
    // A remembered Tailscale address must not delay LAN on a network that can reach it.
    expect(orderDirectEndpoints([tunnel, tailscale, lan], tailscale)).toEqual([
      lan,
      tailscale,
      tunnel
    ])
    expect(orderDirectEndpoints([lan, otherLan, tailscale], otherLan)).toEqual([
      otherLan,
      lan,
      tailscale
    ])
    expect(orderDirectEndpoints([lan, lan, tailscale], lan)).toEqual([lan, tailscale])
  })

  it('builds host candidates with unreachable Relay-paired addresses filtered out', () => {
    const host: HostProfile = {
      id: 'h',
      name: 'Desk',
      endpoint: tailscale,
      directEndpoints: [lan, tunnel],
      deviceToken: 'token',
      publicKeyB64: 'key',
      lastConnected: 0
    }
    expect(hostDirectEndpointCandidates(host)).toEqual([lan, tailscale, tunnel])
    expect(hostDirectEndpointCandidates(host, tailscale)).toEqual([lan, tailscale, tunnel])
    expect(hostDirectEndpointCandidates(host, lan)).toEqual([lan, tailscale, tunnel])

    const relay = {
      v: 1 as const,
      directorUrl: 'https://relay.onorca.dev',
      cellUrl: 'https://relay-c1.onorca.dev',
      assignmentEpoch: 1,
      relayHostId: 'relay-host',
      e2eeFraming: 2 as const
    }
    expect(
      hostDirectEndpointCandidates({
        endpoint: 'ws://127.0.0.1:6768',
        directEndpoints: [lan, 'ws://169.254.1.2:6768'],
        relay
      })
    ).toEqual([lan])
    // A relay-less host keeps every address because direct is its only route.
    expect(
      hostDirectEndpointCandidates({
        endpoint: 'ws://127.0.0.1:6768',
        directEndpoints: [lan]
      })
    ).toEqual(['ws://127.0.0.1:6768', lan])
  })
})
