import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HIGH_LATENCY_LIVENESS_IDLE_MS,
  HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS,
  HIGH_LATENCY_MISSED_PROBE_LIMIT,
  LIVENESS_IDLE_MS,
  LIVENESS_PROBE_TIMEOUT_MS,
  MISSED_PROBE_LIMIT
} from './rpc-session-liveness-probe'
import {
  RpcSessionLivenessWatchdog,
  type RpcSessionIdentity
} from './rpc-session-liveness-watchdog'
import { createMobileRelayLivenessWatchdog } from '../relay/mobile-relay-liveness-watchdog'

const HIGH_LATENCY_TOTAL_MS =
  HIGH_LATENCY_LIVENESS_IDLE_MS +
  HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS * HIGH_LATENCY_MISSED_PROBE_LIMIT
const DEFAULT_TOTAL_MS = LIVENESS_IDLE_MS + LIVENESS_PROBE_TIMEOUT_MS * MISSED_PROBE_LIMIT

describe('RpcSessionLivenessWatchdog path-aware thresholds', () => {
  afterEach(() => vi.useRealTimers())

  it('keeps the LAN default budget at idle 20s plus three 8s probe timeouts', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const session: RpcSessionIdentity = {}
    const terminate = vi.fn()
    const watchdog = new RpcSessionLivenessWatchdog({
      transport: 'direct',
      sendProbe: () => true,
      terminate
    })
    watchdog.start(session)
    vi.advanceTimersByTime(DEFAULT_TOTAL_MS - 1)
    expect(terminate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(terminate).toHaveBeenCalledTimes(1)
  })

  it('uses the relaxed high-latency budget for Tailscale/relay paths', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const session: RpcSessionIdentity = {}
    const probeTimes: number[] = []
    const terminate = vi.fn()
    const watchdog = new RpcSessionLivenessWatchdog({
      transport: 'direct',
      getProbeTiming: () => ({
        idleProbeMs: HIGH_LATENCY_LIVENESS_IDLE_MS,
        probeTimeoutMs: HIGH_LATENCY_LIVENESS_PROBE_TIMEOUT_MS,
        missedProbeLimit: HIGH_LATENCY_MISSED_PROBE_LIMIT
      }),
      sendProbe: () => {
        probeTimes.push(Date.now())
        return true
      },
      terminate
    })
    watchdog.start(session)
    vi.advanceTimersByTime(HIGH_LATENCY_LIVENESS_IDLE_MS - 1)
    expect(probeTimes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(probeTimes).toEqual([HIGH_LATENCY_LIVENESS_IDLE_MS])
    vi.advanceTimersByTime(HIGH_LATENCY_TOTAL_MS - HIGH_LATENCY_LIVENESS_IDLE_MS - 1)
    expect(terminate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(terminate).toHaveBeenCalledTimes(1)
    expect(probeTimes).toHaveLength(HIGH_LATENCY_MISSED_PROBE_LIMIT)
  })

  it('uses the relaxed budget for Relay health checks', () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const terminate = vi.fn()
    const watchdog = createMobileRelayLivenessWatchdog({
      logSessionId: 'relay-test',
      timeoutMessage: 'Relay health check failed',
      requestTimeoutMs: 30_000,
      hasWrittenPending: () => false,
      isConnected: () => true,
      sendFrame: () => true,
      onTerminate: terminate
    })
    watchdog.start({})
    vi.advanceTimersByTime(44_000)
    expect(terminate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(HIGH_LATENCY_TOTAL_MS - 44_000 - 1)
    expect(terminate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(terminate).toHaveBeenCalledTimes(1)
  })
})
