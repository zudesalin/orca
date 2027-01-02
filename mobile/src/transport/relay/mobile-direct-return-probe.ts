import { openAuthenticatedDirectEndpoint } from './mobile-direct-endpoint-probe'
import { connectTimeoutMsForEndpoint } from '../rpc/direct-endpoint-timeouts'
import type { MobileEndpointHysteresis } from '../connection/mobile-endpoint-hysteresis'
import type { RpcClient } from '../rpc/rpc-client-contract'
import type { ScheduleTimer } from '../../platform/timer-scheduler'
import type { MobileConnectionPath } from '../connection/stable-logical-rpc-client'

const DIRECT_PROBE_INTERVAL_MS = 15_000
// After a network change the relay redial holds the mutex for about a second.
const ARRIVAL_BLOCKED_RETRY_MS = 500

// A private-address host authenticates well inside 3 s, Tailscale within one DERP round trip (5 s),
// and public/custom hosts keep the socket's own 12 s.
export function directProbeTimeoutMsForEndpoint(endpoint: string): number {
  return connectTimeoutMsForEndpoint(endpoint)
}

export class DirectReturnProbe {
  private timer: ReturnType<typeof setTimeout> | null = null

  private stopped = false
  private activeProbe: AbortController | null = null
  private recheckPending = false

  constructor(
    private readonly deps: {
      now: () => number
      setTimer: ScheduleTimer
      clearTimer: typeof clearTimeout
      openDirect: () => RpcClient
      directPath: Exclude<MobileConnectionPath, 'relay'>
      directProbeTimeoutMs: number
    },
    private readonly hooks: {
      hysteresis: MobileEndpointHysteresis
      canSchedule: () => boolean
      canAttempt: () => boolean
      isCurrentPath: (path: MobileConnectionPath) => boolean
      onProbeResult: (reachable: boolean) => void
      beginOperation: () => void
      migrate: (
        client: RpcClient,
        path: MobileConnectionPath,
        shouldAbort: () => boolean
      ) => Promise<void>
      onDirectMigrated: () => Promise<void>
      afterProbe: () => void
    }
  ) {}

  schedule(delayMs = this.intervalMs()): void {
    if (this.stopped || !this.hooks.canSchedule() || this.timer) {
      return
    }
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      void this.probe()
    }, delayMs)
  }

  probeNow(): void {
    this.clear()
    this.schedule(0)
  }

  // Bring a scheduled idle probe forward (network-change, focus, or a newly listed desktop endpoint).
  recheck(fresh = false): void {
    if (this.stopped || !this.hooks.canSchedule()) {
      return
    }
    if (fresh) {
      this.hooks.hysteresis.recordFreshEvidence()
    }
    if (this.activeProbe) {
      this.recheckPending = true
      return
    }
    this.clear()
    const wait = this.hooks.hysteresis.isArrival()
      ? this.hooks.hysteresis.arrivalWaitMs(this.deps.now())
      : 0
    this.schedule(wait)
  }

  // App resume is fresh evidence, so a cooldown from before backgrounding does not delay LAN.
  resume(): void {
    this.recheck(true)
  }

  // A dial begun on the previous network can only time out, so drop it uncounted and probe now.
  arrive(): void {
    if (this.stopped || !this.hooks.canSchedule()) {
      return
    }
    this.hooks.hysteresis.recordNetworkArrival()
    this.activeProbe?.abort()
    this.clear()
    this.schedule(this.hooks.hysteresis.arrivalWaitMs(this.deps.now()))
  }

  clear(): void {
    if (this.timer) {
      this.deps.clearTimer(this.timer)
      this.timer = null
    }
  }

  // Backgrounding: a dial frozen by the OS would only time out and arm the failure cooldown, so drop it uncounted.
  pause(): void {
    this.clear()
    this.recheckPending = false
    this.abort()
  }

  // Abort an in-flight probe without stopping future scheduled probes (e.g. when relay recovery needs the mutex).
  abort(): void {
    this.activeProbe?.abort()
  }

  stop(): void {
    this.stopped = true
    this.recheckPending = false
    this.clear()
    this.activeProbe?.abort()
  }

  private async probe(): Promise<void> {
    if (this.stopped) {
      return
    }
    const now = this.deps.now()
    if (!this.hooks.canAttempt() || !this.hooks.hysteresis.canProbe(now)) {
      if (!this.hooks.hysteresis.canProbe(now)) {
        this.schedule(this.hooks.hysteresis.nextProbeDelayMs(now, this.intervalMs()))
      } else {
        this.schedule(this.hooks.hysteresis.isArrival() ? ARRIVAL_BLOCKED_RETRY_MS : undefined)
      }
      return
    }
    const controller = new AbortController()
    this.activeProbe = controller
    this.hooks.beginOperation()
    let successful: Awaited<ReturnType<typeof openAuthenticatedDirectEndpoint>> = null
    try {
      successful = await openAuthenticatedDirectEndpoint(
        this.deps.openDirect,
        this.deps.directProbeTimeoutMs,
        controller.signal
      )
      if (this.stopped || controller.signal.aborted) {
        return
      }
      this.hooks.onProbeResult(successful !== null)
      if (!successful) {
        this.hooks.hysteresis.recordDirectFailure(this.deps.now())
        return
      }
      if (!this.hooks.hysteresis.recordDirectSuccess(this.deps.now())) {
        return
      }
      const path = successful.getActivePath?.() ?? this.deps.directPath
      // The same direct tier answering again is not an upgrade: back off instead of redialing it.
      if (this.hooks.isCurrentPath(path)) {
        this.hooks.hysteresis.recordDirectFailure(this.deps.now())
        return
      }
      const candidate = successful
      // Migration owns the candidate, including closing it if cutover is canceled.
      successful = null
      try {
        await this.hooks.migrate(candidate, path, () => this.stopped)
      } catch (error) {
        if (this.stopped) {
          return
        }
        throw error
      }
      if (this.stopped) {
        return
      }
      this.hooks.hysteresis.recordDirectMigration(this.deps.now())
      await this.hooks.onDirectMigrated()
    } finally {
      this.activeProbe = null
      successful?.close()
      // Release the probe mutex and replay recovery queued by a concurrent relay drop/backoff timer.
      this.hooks.afterProbe()
      if (this.recheckPending) {
        this.recheckPending = false
        this.schedule(0)
      } else {
        this.schedule()
      }
    }
  }

  private intervalMs(): number {
    return this.hooks.hysteresis.nextProbeDelayMs(this.deps.now(), DIRECT_PROBE_INTERVAL_MS)
  }
}
