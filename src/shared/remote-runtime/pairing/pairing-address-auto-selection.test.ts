import { describe, expect, it } from 'vitest'
import {
  selectAutoAdvertisedPairingAddress,
  selectAutoAdvertisedPairingAddresses
} from './pairing-address-auto-selection'

describe('selectAutoAdvertisedPairingAddress', () => {
  it('skips container and cluster interfaces but keeps the tun0 VPN', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'kube-bridge', address: '10.96.0.1' },
        { name: 'tunl0', address: '10.244.0.1' },
        { name: 'vxlan.calico', address: '10.244.1.0' },
        { name: 'podman0', address: '10.88.0.1' },
        { name: 'incusbr0', address: '10.12.0.1' },
        { name: 've-web', address: '192.168.77.1' },
        { name: 'tun0', address: '10.8.0.2' }
      ])
    ).toBe('10.8.0.2')
  })

  it('prefers a real adapter over an earlier tunnel adapter', () => {
    expect(
      selectAutoAdvertisedPairingAddress([
        { name: 'singbox_tun', address: '172.18.0.1', hasDefaultRoute: true, tunnel: true },
        { name: 'Wi-Fi', address: '192.168.0.103' }
      ])
    ).toBe('192.168.0.103')
  })

  it('orders LAN then Tailscale then other tunnels, skipping bridges', () => {
    expect(
      selectAutoAdvertisedPairingAddresses([
        { name: 'singbox_tun', address: '172.18.0.1', tunnel: true },
        { name: 'tailscale0', address: '100.101.102.103', tailscale: true },
        { name: 'docker0', address: '172.17.0.1' },
        { name: 'en0', address: '192.168.0.102' },
        { name: 'eth1', address: '10.0.0.5' },
        { name: 'en0', address: '192.168.0.102' }
      ])
    ).toEqual(['192.168.0.102', '10.0.0.5', '100.101.102.103', '172.18.0.1'])
  })

  it('falls back to Tailscale when there is no LAN adapter and omits bridge-only hosts', () => {
    expect(
      selectAutoAdvertisedPairingAddresses([
        { name: 'docker0', address: '172.17.0.1' },
        { name: 'tailscale0', address: '100.101.102.103', tailscale: true }
      ])
    ).toEqual(['100.101.102.103'])
    expect(
      selectAutoAdvertisedPairingAddresses([{ name: 'docker0', address: '172.17.0.1' }])
    ).toEqual([])
  })
})
