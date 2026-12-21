import type { HostProfile } from '../../host-catalog/host-profile'
import { isUnreachableFromPhone } from './undialable-direct-endpoint'
import { orderDirectEndpoints } from '../rpc/direct-endpoint-timeouts'

type HostDirectEndpointSource = Pick<HostProfile, 'endpoint' | 'directEndpoints' | 'relay'>

/**
 * Direct addresses for a host in dial order: the remembered endpoint first, then LAN, Tailscale and
 * other routes. A Relay-paired host drops loopback/link-local addresses that can never answer a phone.
 */
export function hostDirectEndpointCandidates(
  host: HostDirectEndpointSource,
  preferred?: string | null
): string[] {
  const unique = [...new Set([host.endpoint, ...(host.directEndpoints ?? [])].filter(Boolean))]
  const dialable =
    host.relay !== undefined
      ? unique.filter((endpoint) => !isUnreachableFromPhone(endpoint))
      : unique
  return orderDirectEndpoints(dialable, preferred)
}
