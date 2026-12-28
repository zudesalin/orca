import type {
  DeviceCredentialInstalled,
  MobileRelayEndpoint
} from '../../../src/shared/remote-runtime/relay/mobile-relay-credential-contract'
import type { MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import type { HostProfile } from '../host-catalog/host-profile'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'

export function directHost(
  offer: PairingOffer,
  hostId: string,
  name: string,
  lastConnected: number,
  selectedEndpoint?: string,
  openedBy?: string
): HostProfile {
  const endpoint = selectedEndpoint ?? offer.endpoint
  const directEndpoints = rememberedDirectEndpoints(offer, endpoint)
  return {
    id: hostId,
    name,
    endpoint,
    ...(directEndpoints.length > 1 ? { directEndpoints } : {}),
    deviceToken: offer.deviceToken,
    publicKeyB64: offer.publicKeyB64,
    lastConnected,
    openedBy
  }
}

export function relayHost(
  journal: MobileRelayPairingJournal,
  relay: MobileRelayEndpoint,
  selectedEndpoint?: string
): HostProfile {
  const host = journal.metadata.host
  const endpoint = selectedEndpoint ?? host.endpoint
  const directEndpoints = rememberedDirectEndpoints(
    {
      endpoint: host.endpoint,
      directEndpoints: host.directEndpoints
    },
    endpoint
  )
  return {
    ...host,
    endpoint,
    ...(directEndpoints.length > 1 ? { directEndpoints } : {}),
    deviceToken: journal.secrets.deviceToken,
    relay
  }
}

/** The successful pairing endpoint becomes the preferred reconnect target, with the other tiers behind it. */
export function rememberedDirectEndpoints(
  offer: { endpoint: string; directEndpoints?: readonly string[] },
  selectedEndpoint: string
): string[] {
  return [
    ...new Set([selectedEndpoint, ...(offer.directEndpoints ?? []), offer.endpoint].filter(Boolean))
  ]
}

export function assertCommittedInstall(
  status:
    | { state: 'not-found' }
    | { state: 'committed'; result: DeviceCredentialInstalled }
    | undefined,
  installed: DeviceCredentialInstalled
): void {
  if (
    !status ||
    status.state !== 'committed' ||
    JSON.stringify(status.result) !== JSON.stringify(installed)
  ) {
    throw new Error('relay credential install was not authoritatively reconciled')
  }
}
