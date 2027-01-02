import { classifyRemotePairingHostname } from '../../../../src/shared/remote-runtime/pairing/remote-pairing-address'
import { isTailscaleEndpoint } from '../../../../src/shared/remote-runtime/remote-runtime-tailscale-hint'

export type DirectEndpointTier = 'lan' | 'tailscale' | 'other'

// LAN fails fast so Tailscale can answer; Tailscale gets one DERP round trip extra before Relay.
export const DIRECT_TIER_CONNECT_TIMEOUT_MS: Record<DirectEndpointTier, number> = {
  lan: 3_000,
  tailscale: 5_000,
  other: 12_000
}

export function directEndpointTier(endpoint: string): DirectEndpointTier {
  try {
    if (isTailscaleEndpoint(endpoint)) {
      return 'tailscale'
    }
    const kind = classifyRemotePairingHostname(new URL(endpoint).hostname)
    if (kind === 'lan' || kind === 'loopback') {
      return 'lan'
    }
    return kind === 'tailscale' ? 'tailscale' : 'other'
  } catch {
    return 'other'
  }
}

export function connectTimeoutMsForEndpoint(endpoint: string): number {
  return DIRECT_TIER_CONNECT_TIMEOUT_MS[directEndpointTier(endpoint)]
}

/**
 * Ordered dial list: LAN, then Tailscale, then any other route. A remembered endpoint leads its
 * own tier so a remembered Tailscale address never delays a reachable LAN.
 * Desktop order is kept within a tier.
 */
export function orderDirectEndpoints(
  endpoints: readonly string[],
  preferred?: string | null
): string[] {
  const unique = [...new Set(endpoints.filter((endpoint) => endpoint.length > 0))]
  const ordered = (['lan', 'tailscale', 'other'] as const).flatMap((tier) =>
    unique.filter((endpoint) => directEndpointTier(endpoint) === tier)
  )
  if (preferred && ordered.includes(preferred)) {
    const index = ordered.indexOf(preferred)
    const tier = directEndpointTier(preferred)
    const tierStart = ordered.findIndex((endpoint) => directEndpointTier(endpoint) === tier)
    if (index > tierStart) {
      ordered.splice(index, 1)
      ordered.splice(tierStart, 0, preferred)
    }
  }
  return ordered
}

/** Total time a sequential dial may spend working through these endpoints before giving up. */
export function directEndpointsConnectBudgetMs(endpoints: readonly string[]): number {
  return endpoints.reduce((total, endpoint) => total + connectTimeoutMsForEndpoint(endpoint), 0)
}
