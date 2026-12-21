import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = new Map<string, string>()
let phoneIp = '192.168.1.20'

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => void storage.set(key, value))
  }
}))

vi.mock('expo-network', () => ({
  getIpAddressAsync: async () => phoneIp,
  getNetworkStateAsync: async () => ({ type: 'WIFI' }),
  NetworkStateType: { NONE: 'NONE', CELLULAR: 'CELLULAR' }
}))

const { lastGoodDirectEndpointHere, lastGoodPathWasDirectHere, recordHostGoodPath } =
  await import('./host-path-memory')

const ENDPOINT = 'ws://192.168.1.10:6768'

describe('host path memory preferred direct endpoint', () => {
  beforeEach(() => {
    storage.clear()
    phoneIp = '192.168.1.20'
  })

  it('remembers the direct endpoint that answered on this network', async () => {
    await recordHostGoodPath('h', 'direct', ENDPOINT)
    expect(await lastGoodPathWasDirectHere('h')).toBe(true)
    expect(await lastGoodDirectEndpointHere('h')).toBe(ENDPOINT)
  })

  it('keeps the remembered endpoint across a path-only direct write and drops it on Relay', async () => {
    await recordHostGoodPath('h', 'direct', ENDPOINT)
    await recordHostGoodPath('h', 'direct')
    expect(await lastGoodDirectEndpointHere('h')).toBe(ENDPOINT)

    await recordHostGoodPath('h', 'relay')
    expect(await lastGoodPathWasDirectHere('h')).toBe(false)
    expect(await lastGoodDirectEndpointHere('h')).toBeNull()
  })

  it('ignores a remembered endpoint from another network', async () => {
    await recordHostGoodPath('h', 'direct', ENDPOINT)
    phoneIp = '10.0.0.20'
    expect(await lastGoodDirectEndpointHere('h')).toBeNull()
    expect(await lastGoodPathWasDirectHere('h')).toBe(false)
  })
})
