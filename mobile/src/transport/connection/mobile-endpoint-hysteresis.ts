// After a live direct session fell back to Relay, stay put this long before probing direct again.
const FALLBACK_DWELL_MS = 60_000
// A failed direct probe backs off so a dead address is not dialed on every timer tick.
const FAILURE_COOLDOWN_MS = 60_000
// Joining a new Wi-Fi is fresh evidence; one arrival upgrade per dwell keeps edge-of-range flapping down.
const ARRIVAL_DWELL_MS = 15_000

export class MobileEndpointHysteresis {
  private cooldownUntil = 0
  private fallbackUntil = 0
  private arrived = false
  private lastArrivalUpgradeAt = -Infinity

  // Any authenticated direct session is preferred over Relay; a network arrival or app resume clears the backoff.
  recordDirectSuccess(now: number): boolean {
    return this.canProbe(now)
  }

  // A failed direct probe backs off; a pending arrival is over because this network just failed.
  recordDirectFailure(now: number): void {
    this.arrived = false
    this.cooldownUntil = now + FAILURE_COOLDOWN_MS
  }

  // A Relay takeover after live direct starts the fallback dwell; Relay-to-Relay swaps say nothing about direct.
  recordRelayTakeover(now: number, fromLiveDirect: boolean): void {
    if (fromLiveDirect) {
      this.fallbackUntil = now + FALLBACK_DWELL_MS
    }
  }

  recordDirectMigration(now: number): void {
    if (this.arrived) {
      this.lastArrivalUpgradeAt = now
    }
    this.arrived = false
  }

  // Lasts until the next direct failure or upgrade.
  recordNetworkArrival(): void {
    this.arrived = true
    this.clearBackoff()
  }

  // App resume and a newly discovered endpoint are fresh evidence, not a retry of the failed attempt.
  recordFreshEvidence(): void {
    this.clearBackoff()
  }

  // One arrival upgrade per dwell, so Wi-Fi at the edge of range can't flap the path; a later arrival waits out the rest.
  arrivalWaitMs(now: number): number {
    return Math.max(0, this.lastArrivalUpgradeAt + ARRIVAL_DWELL_MS - now)
  }

  isArrival(): boolean {
    return this.arrived
  }

  canProbe(now: number): boolean {
    if (now < this.cooldownUntil) {
      return false
    }
    return this.arrived || now >= this.fallbackUntil
  }

  nextProbeDelayMs(now: number, idleIntervalMs: number): number {
    if (now < this.cooldownUntil) {
      return this.cooldownUntil - now
    }
    if (!this.arrived && now < this.fallbackUntil) {
      return this.fallbackUntil - now
    }
    if (this.arrived) {
      const wait = this.arrivalWaitMs(now)
      if (wait > 0) {
        return wait
      }
    }
    return idleIntervalMs
  }

  private clearBackoff(): void {
    this.cooldownUntil = 0
    this.fallbackUntil = 0
  }
}
