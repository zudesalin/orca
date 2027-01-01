import { isLoopbackEndpoint } from '#shared/network/loopback-address'
import { isTailscaleEndpoint } from '#shared/remote-runtime/remote-runtime-tailscale-hint'
import type { PairingOffer } from '#shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ConnectOptions, connect } from '../transport/rpc/direct-rpc-connect'
import { DIRECT_TIER_CONNECT_TIMEOUT_MS } from '../transport/rpc/direct-endpoint-timeouts'
import { isUnreachableFromPhone } from '../transport/connection/undialable-direct-endpoint'
import type {
  PairingCandidate,
  PairingDirectTier,
  PairingCandidateWinner
} from './pairing-candidate-race'
import { PairingCodeRejectedError, racePairingCandidates } from './pairing-candidate-race'
import type { PairingCandidateClient } from './mobile-relay-physical-client'

// LAN must fail fast so Tailscale (and Relay) can answer within the polling window; Tailscale gets
// one DERP round trip extra before falling through to Relay.
export const PAIRING_DIRECT_TIER_TIMEOUT_MS: Record<PairingDirectTier, number> = {
  lan: DIRECT_TIER_CONNECT_TIMEOUT_MS.lan,
  tailscale: DIRECT_TIER_CONNECT_TIMEOUT_MS.tailscale
}

export type DirectPairingStage = {
  tier: PairingDirectTier
  endpoints: string[]
  timeoutMs: number
  dial: () => PairingCandidate[]
}

export function pairingDirectTier(endpoint: string): PairingDirectTier {
  return isTailscaleEndpoint(endpoint) ? 'tailscale' : 'lan'
}

/** Ordered direct endpoints: LAN first, then Tailscale, preserving desktop order within each tier. */
export function orderPairingDirectEndpoints(offer: {
  endpoint: string
  directEndpoints?: readonly string[]
}): string[] {
  const unique = [
    ...new Set([...(offer.directEndpoints ?? []), offer.endpoint].filter((e) => e.length > 0))
  ]
  const lan = unique.filter((endpoint) => pairingDirectTier(endpoint) === 'lan')
  const tailscale = unique.filter((endpoint) => pairingDirectTier(endpoint) === 'tailscale')
  return [...lan, ...tailscale]
}

/**
 * Stages a phone dials in order: same-Wi-Fi LAN, then Tailscale, then (owned by the coordinator)
 * Relay. A Relay offer's loopback listener is kept only as a simulator last resort; link-local
 * addresses never answer a phone.
 */
export function planDirectPairingStages(args: {
  offer: Pick<PairingOffer, 'endpoint' | 'deviceToken' | 'publicKeyB64' | 'directEndpoints'>
  relayOffer: boolean
  connect: typeof connect
  options: ConnectOptions
  // Registered as soon as it dials, so dispose() closes it whatever happens next.
  track: (client: PairingCandidateClient) => void
}): { stages: DirectPairingStage[]; lastResort: (() => PairingCandidate) | null } {
  const { offer } = args
  const ordered = orderPairingDirectEndpoints(offer)
  const dialable = args.relayOffer
    ? ordered.filter((endpoint) => !isUnreachableFromPhone(endpoint))
    : ordered
  const loopbackEndpoint = args.relayOffer
    ? ordered.find((endpoint) => isLoopbackEndpoint(endpoint))
    : undefined
  const candidate = (endpoint: string): PairingCandidate => {
    const client = args.connect(endpoint, offer.deviceToken, offer.publicKeyB64, args.options)
    args.track(client)
    return { path: 'direct', client, tier: pairingDirectTier(endpoint), endpoint }
  }
  const tiers: PairingDirectTier[] = ['lan', 'tailscale']
  const stages = tiers.flatMap((tier): DirectPairingStage[] => {
    const endpoints = dialable.filter((endpoint) => pairingDirectTier(endpoint) === tier)
    if (endpoints.length === 0) {
      return []
    }
    return [
      {
        tier,
        endpoints,
        timeoutMs: PAIRING_DIRECT_TIER_TIMEOUT_MS[tier],
        dial: () => endpoints.map(candidate)
      }
    ]
  })
  return {
    stages,
    lastResort: loopbackEndpoint ? () => candidate(loopbackEndpoint) : null
  }
}

export async function racePairingWithLastResort(
  candidates: readonly PairingCandidate[],
  lastResort: (() => PairingCandidate) | null,
  isDisposed: () => boolean,
  timeoutMs?: number
): Promise<PairingCandidateWinner> {
  try {
    return await racePairingCandidates(candidates, { timeoutMs })
  } catch (error) {
    const refused = error instanceof PairingCodeRejectedError && error.byDesktop
    if (!lastResort || refused || isDisposed()) {
      throw error
    }
    try {
      return await racePairingCandidates([lastResort()], { timeoutMs })
    } catch (lastError) {
      // A desktop that answered and refused the code says more than the unreachable route's failure.
      throw lastError instanceof PairingCodeRejectedError ? lastError : error
    }
  }
}
