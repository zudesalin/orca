export type PairingNetworkInterface = {
  name: string
  address: string
  hasDefaultRoute?: boolean
  /** A VPN/TUN adapter: phones on the LAN usually cannot dial it, so a real adapter wins. */
  tunnel?: boolean
  /** A Tailscale adapter's 100.64/10 address: a phone on the same tailnet can dial it from any network. */
  tailscale?: boolean
}

// Why: known bridge labels are host-local, while vEthernet needs positive route evidence because
// External Switch management adapters are reachable; subnets overlap real corporate LANs.
const VIRTUAL_BRIDGE_INTERFACE_PATTERN =
  /^(?:docker|podman|br-|virbr|vmnet|vboxnet|veth|v[ebz]-|lxcbr|lxdbr|incusbr|cni|flannel|cali|cilium|kube-|tunl|bridge)|\.cali(?:co)?$|VMware Network Adapter|VirtualBox Host-Only/i
const HYPER_V_INTERFACE_PATTERN = /^vEthernet /i
const HOST_LOCAL_HYPER_V_INTERFACE_PATTERN =
  /^vEthernet \((?:Default Switch|WSL(?: \(Hyper-V firewall\))?)\)$/i

export function isVirtualBridgeInterface(name: string, hasDefaultRoute?: boolean): boolean {
  if (HOST_LOCAL_HYPER_V_INTERFACE_PATTERN.test(name)) {
    return true
  }
  if (HYPER_V_INTERFACE_PATTERN.test(name)) {
    return hasDefaultRoute !== true
  }
  return VIRTUAL_BRIDGE_INTERFACE_PATTERN.test(name)
}

// Share QR and picker selection to avoid advertising a different address. Bridges remain manually selectable.
// Same-Wi-Fi LAN wins first, then Tailscale for phones off the LAN, then other tunnels as a last resort.
// Undefined omits direct addressing: Relay carries its own invite, while LAN-only pairing refuses.
export function selectAutoAdvertisedPairingAddresses(
  interfaces: readonly PairingNetworkInterface[]
): string[] {
  const advertisable = interfaces.filter(
    (iface) => !isVirtualBridgeInterface(iface.name, iface.hasDefaultRoute)
  )
  const lan = advertisable.filter((iface) => !iface.tailscale && !iface.tunnel)
  const tailscale = advertisable.filter((iface) => iface.tailscale)
  const tunnel = advertisable.filter((iface) => iface.tunnel && !iface.tailscale)
  return [...new Set([...lan, ...tailscale, ...tunnel].map((iface) => iface.address))]
}

export function selectAutoAdvertisedPairingAddress(
  interfaces: readonly PairingNetworkInterface[]
): string | undefined {
  return selectAutoAdvertisedPairingAddresses(interfaces)[0]
}
