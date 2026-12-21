import type { DeviceRegistry } from './device-registry'
import { resolveAdvertisedPairingEndpoint } from './network/pairing-endpoint'
import {
  DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE,
  E2EE_KEY_UNAVAILABLE_GUIDANCE,
  pairingUnavailable,
  type PairingOfferUnavailable
} from '../runtime-rpc-pairing-types'

export type PairingOfferPrerequisitesHost = {
  pairingInitializationFailure: PairingOfferUnavailable | null
  webSocketEndpoint: string | null
  deviceRegistry: DeviceRegistry | null
  e2eePublicKey: string | null
}

export type PairingOfferPrerequisites =
  | PairingOfferUnavailable
  | {
      available: true
      endpoint: string
      directEndpoints: string[]
      publicKeyB64: string
      deviceRegistry: DeviceRegistry
    }

export function validatePairingOfferPrerequisites(
  host: PairingOfferPrerequisitesHost,
  args: {
    address?: string | null
    addresses?: readonly string[] | null
    createdByDeviceId?: string
  }
): PairingOfferPrerequisites {
  if (host.pairingInitializationFailure) {
    return host.pairingInitializationFailure
  }
  if (!host.webSocketEndpoint) {
    return pairingUnavailable(
      'websocket_unavailable',
      'WebSocket pairing is unavailable. Inspect preceding runtime errors and choose an unused --port if the listener failed.'
    )
  }
  if (!host.deviceRegistry) {
    return pairingUnavailable('device_registry_unavailable', DEVICE_REGISTRY_UNAVAILABLE_GUIDANCE)
  }
  if (!host.e2eePublicKey) {
    return pairingUnavailable('e2ee_key_unavailable', E2EE_KEY_UNAVAILABLE_GUIDANCE)
  }
  const requested = [
    ...(args.address ? [args.address] : []),
    ...(args.addresses ?? []).filter((address) => address.trim().length > 0)
  ]
  const resolved: string[] = []
  for (const [index, address] of (requested.length > 0 ? requested : [null]).entries()) {
    const advertised = resolveAdvertisedPairingEndpoint(host.webSocketEndpoint, address)
    if (!advertised.ok) {
      // The primary address failing is fatal; skip a stale secondary interface so others stay usable.
      if (index === 0 || requested.length === 0) {
        return pairingUnavailable(advertised.reason, advertised.guidance)
      }
      continue
    }
    if (!resolved.includes(advertised.endpoint)) {
      resolved.push(advertised.endpoint)
    }
  }
  if (resolved.length === 0) {
    const advertised = resolveAdvertisedPairingEndpoint(host.webSocketEndpoint, null)
    if (!advertised.ok) {
      return pairingUnavailable(advertised.reason, advertised.guidance)
    }
    resolved.push(advertised.endpoint)
  }
  // Network and Relay preparation can yield. Check the creator at the synchronous mint boundary.
  if (
    args.createdByDeviceId &&
    !host.deviceRegistry
      .listDevices({ fresh: true })
      .some((device) => device.deviceId === args.createdByDeviceId)
  ) {
    return pairingUnavailable('revoked', 'The device that requested this pairing was revoked.')
  }
  return {
    available: true,
    endpoint: resolved[0]!,
    directEndpoints: resolved,
    publicKeyB64: host.e2eePublicKey,
    deviceRegistry: host.deviceRegistry
  }
}
