import {
  DECISIVE_PROBE_TIMEOUT_MS,
  HIGH_LATENCY_LIVENESS_IDLE_MS,
  HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS,
  HIGH_LATENCY_MISSED_PROBE_LIMIT,
  livenessProbeFrame
} from '../rpc/rpc-session-liveness-probe'
import {
  RpcSessionLivenessWatchdog,
  type RpcSessionIdentity
} from '../rpc/rpc-session-liveness-watchdog'
import type { ForegroundNudgeReason } from '../connection/connection-state'
import type { ConnectionLogSink } from '../../diagnostics/connection/connection-log-types'
import type { RpcRequestFrame } from '../rpc/rpc-envelope-fields'

export function createMobileRelayLivenessWatchdog(args: {
  logSessionId: string
  timeoutMessage: string
  requestTimeoutMs: number
  hasWrittenPending: () => boolean
  isConnected: () => boolean
  sendFrame: (frame: RpcRequestFrame) => boolean
  onLog?: ConnectionLogSink
  onTerminate: () => void
}): RpcSessionLivenessWatchdog {
  let logSequence = 0
  return new RpcSessionLivenessWatchdog({
    transport: 'relay',
    // A link silent past the request timeout carries no reply the phone still awaits.
    isLinkBusy: (framesArrived, silentMs) =>
      framesArrived || (silentMs < args.requestTimeoutMs && args.hasWrittenPending()),
    // Relay crosses DERP edges with multi-second RTT spikes; keep idle checks tolerant like Tailscale.
    idleProbeMs: HIGH_LATENCY_LIVENESS_IDLE_MS,
    probeTimeoutMs: HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS,
    missedProbeLimit: HIGH_LATENCY_MISSED_PROBE_LIMIT,
    voluntaryProbeMinIntervalMs: 10_000,
    sendProbe: (_identity, id) => args.isConnected() && args.sendFrame(livenessProbeFrame(id)),
    onTimeout: (evidence) =>
      args.onLog?.({
        id: `relay-liveness-${args.logSessionId}-${++logSequence}`,
        ts: Date.now(),
        level: 'error',
        code: 'liveness-timeout',
        path: 'relay',
        message: args.timeoutMessage,
        detail: `${evidence.reason}; ${evidence.missedProbes}/${evidence.missedProbeLimit} probes missed; last authenticated activity ${evidence.lastInboundAgeMs}ms ago`
      }),
    terminate: args.onTerminate
  })
}

// Relay has nothing faster to fail over to, so a network change gets two 4 s strikes (as Tailscale
// does): one late reply on a slow or tethered cellular path would only tear down and redial Relay.
export const RELAY_NETWORK_CHANGE_PROBE_LIMIT = 2

export function probeRelayOnForeground(
  watchdog: RpcSessionLivenessWatchdog,
  identity: RpcSessionIdentity,
  reason: ForegroundNudgeReason
): void {
  if (reason === 'app-resume') {
    watchdog.probeAfterBackground(identity)
  } else if (reason === 'network-change') {
    watchdog.probeNow(identity, DECISIVE_PROBE_TIMEOUT_MS, RELAY_NETWORK_CHANGE_PROBE_LIMIT)
  } else {
    watchdog.probeNow(identity)
  }
}
