import { describe, expect, it } from 'vitest'
import { MobileEndpointHysteresis } from './mobile-endpoint-hysteresis'

describe('MobileEndpointHysteresis', () => {
  it('takes an authenticated direct path immediately so a reachable LAN upgrades on the first probe', () => {
    const hysteresis = new MobileEndpointHysteresis()
    expect(hysteresis.canProbe(0)).toBe(true)
    expect(hysteresis.recordDirectSuccess(0)).toBe(true)
  })

  it('backs off after a failed probe and rechecks on network arrival or fresh evidence', () => {
    const hysteresis = new MobileEndpointHysteresis()
    hysteresis.recordDirectFailure(1_000)
    expect(hysteresis.canProbe(1_000)).toBe(false)
    expect(hysteresis.canProbe(60_999)).toBe(false)
    expect(hysteresis.nextProbeDelayMs(1_000, 15_000)).toBe(60_000)
    expect(hysteresis.canProbe(61_000)).toBe(true)

    hysteresis.recordNetworkArrival()
    expect(hysteresis.isArrival()).toBe(true)
    expect(hysteresis.canProbe(61_000)).toBe(true)
    expect(hysteresis.arrivalWaitMs(61_000)).toBe(0)

    hysteresis.recordDirectFailure(62_000)
    hysteresis.recordFreshEvidence()
    expect(hysteresis.canProbe(62_000)).toBe(true)
  })

  it('waits out the fallback dwell after live LAN falls back to Relay, waived by network arrival', () => {
    const hysteresis = new MobileEndpointHysteresis()
    hysteresis.recordRelayTakeover(1_000, false)
    expect(hysteresis.canProbe(1_000)).toBe(true)

    hysteresis.recordRelayTakeover(1_000, true)
    expect(hysteresis.canProbe(1_000)).toBe(false)
    expect(hysteresis.canProbe(60_999)).toBe(false)
    expect(hysteresis.recordDirectSuccess(1_000)).toBe(false)
    expect(hysteresis.nextProbeDelayMs(1_000, 15_000)).toBe(60_000)
    expect(hysteresis.recordDirectSuccess(61_000)).toBe(true)

    hysteresis.recordRelayTakeover(62_000, true)
    hysteresis.recordNetworkArrival()
    expect(hysteresis.canProbe(62_000)).toBe(true)
  })

  it('limits arrival upgrades to one dwell while keeping the next arrival on schedule', () => {
    const hysteresis = new MobileEndpointHysteresis()
    hysteresis.recordNetworkArrival()
    hysteresis.recordDirectMigration(1_000)
    expect(hysteresis.isArrival()).toBe(false)
    expect(hysteresis.arrivalWaitMs(1_000)).toBe(15_000)
    expect(hysteresis.arrivalWaitMs(15_999)).toBe(1)
    expect(hysteresis.arrivalWaitMs(16_000)).toBe(0)

    hysteresis.recordNetworkArrival()
    expect(hysteresis.arrivalWaitMs(1_000)).toBe(15_000)
    expect(hysteresis.nextProbeDelayMs(1_000, 15_000)).toBe(15_000)
  })
})
