export const LIVENESS_IDLE_MS = 20_000
export const LIVENESS_PROBE_TIMEOUT_MS = 8_000
export const MISSED_PROBE_LIMIT = 3
// DERP-relayed Tailscale and Relay links can stall tens of seconds; tolerate ~100s of silence before redialing.
export const HIGH_LATENCY_LIVENESS_IDLE_MS = 30_000
export const HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS = 12_000
export const HIGH_LATENCY_MISSED_PROBE_LIMIT = 6
export const HIGH_LATENCY_PROBE_TIMING = {
  idleProbeMs: HIGH_LATENCY_LIVENESS_IDLE_MS,
  probeTimeoutMs: HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS,
  missedProbeLimit: HIGH_LATENCY_MISSED_PROBE_LIMIT
}
export const LIVENESS_REQUEST_ID_PREFIX = 'mobile-liveness-'
// One miss ends a session already suspected dead; long enough for radio wake and TCP retransmit before redial.
export const DECISIVE_PROBE_TIMEOUT_MS = 4_000
// LAN replies in <50ms; bound half-open post-background LAN sockets well inside the 5s calm window.
export const LAN_RESUME_PROBE_TIMEOUT_MS = 1_500

// Older desktops ignore the probe flag and answer the full status; either reply proves liveness.
export function livenessProbeFrame(id: string): { id: string; method: string; params: object } {
  return { id, method: 'status.get', params: { probe: true } }
}

export type LivenessProbeTiming = {
  idleProbeMs: number | null
  probeTimeoutMs: number
  missedProbeLimit: number
}

export type LivenessTimeoutEvidence = {
  transport: 'direct' | 'relay'
  reason: 'probe-send-failed' | 'probe-timeout'
  missedProbes: number
  missedProbeLimit: number
  lastInboundAgeMs: number
}

export function resolveLivenessProbeTiming(
  base: LivenessProbeTiming,
  override: Partial<LivenessProbeTiming> | undefined
): LivenessProbeTiming {
  return {
    idleProbeMs: override?.idleProbeMs === undefined ? base.idleProbeMs : override.idleProbeMs,
    probeTimeoutMs: override?.probeTimeoutMs ?? base.probeTimeoutMs,
    missedProbeLimit: override?.missedProbeLimit ?? base.missedProbeLimit
  }
}
