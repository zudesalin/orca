import type { DirectConnectionLog } from '../../diagnostics/connection/direct-connection-log'
import type { RpcClientSocketCloseController } from './rpc-client-socket-close-controller'
import type { RpcClientSocketSession } from './rpc-client-socket-session'
import { HIGH_LATENCY_PROBE_TIMING } from './rpc-session-liveness-probe'
import { RpcSessionLivenessWatchdog } from './rpc-session-liveness-watchdog'

const DIRECT_FOREGROUND_PROBE_MIN_INTERVAL_MS = 10_000

export function createDirectLivenessWatchdog(args: {
  isTailnetActive: () => boolean
  getLivenessSession: () => RpcClientSocketSession | null
  getSocketSession: () => RpcClientSocketSession | null
  socketClose: () => RpcClientSocketCloseController
  sendProbe: (id: string) => boolean
  onTimeout: DirectConnectionLog['livenessTimeout']
}): RpcSessionLivenessWatchdog {
  return new RpcSessionLivenessWatchdog({
    transport: 'direct',
    isLinkBusy: (framesArrived) => framesArrived,
    voluntaryProbeMinIntervalMs: DIRECT_FOREGROUND_PROBE_MIN_INTERVAL_MS,
    getProbeTiming: () => (args.isTailnetActive() ? HIGH_LATENCY_PROBE_TIMING : {}),
    sendProbe: (identity, id) => identity === args.getLivenessSession() && args.sendProbe(id),
    terminate: (identity) => {
      const livenessSession = args.getLivenessSession()
      if (identity === livenessSession && args.getSocketSession() === livenessSession) {
        args.socketClose().forceClose(livenessSession)
      }
    },
    onTimeout: args.onTimeout
  })
}
