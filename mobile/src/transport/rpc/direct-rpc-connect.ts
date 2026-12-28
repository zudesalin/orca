import { DirectRpcClient } from './direct-rpc-client'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { ConnectionState } from '../connection/connection-state'
import type { PrepareMobileDeviceKeyAuth } from '../encryption/mobile-device-key-auth-contract'
import type { RpcClient } from './rpc-client-contract'
import type { ShowPass } from '../../account/computers/phone-pass'

export type ConnectOptions = {
  onStateChange?: (state: ConnectionState) => void
  onLog?: ConnectionLogSink
  /** The paired host, so the capabilities its loaded page declares are advertised too. */
  hostId?: string
  /** True when this host already connected in the current app session (survives manual Retry). */
  previouslyConnected?: boolean
  /** Optional native Ed25519 device-key auth session provider (injected by native host lifecycle). */
  prepareDeviceKeyAuth?: PrepareMobileDeviceKeyAuth
  /**
   * Other reachable direct addresses for this host, tried after or instead of the dialed endpoint.
   * The client rotates through them when a pre-auth dial fails and remembers the one that answered.
   */
  directEndpoints?: readonly string[]
  /** Called when a direct endpoint authenticated and became the preferred address for reconnects. */
  onEndpointConnected?: (endpoint: string) => void
  /** Only for a computer opened by sign-in: goes before any other call. */
  showPass?: ShowPass
}

export function connect(
  endpoint: string,
  deviceToken: string,
  serverPublicKeyB64: string,
  optionsOrLegacy?: ConnectOptions | ((state: ConnectionState) => void)
): RpcClient {
  const options: ConnectOptions =
    typeof optionsOrLegacy === 'function'
      ? { onStateChange: optionsOrLegacy }
      : (optionsOrLegacy ?? {})
  return new DirectRpcClient(endpoint, deviceToken, serverPublicKeyB64, options)
}
