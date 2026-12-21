import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { connect } from './direct-rpc-connect'

vi.mock(
  '../encryption/direct-e2ee-framing-policy',
  () => import('./legacy-direct-framing-test-policy')
)

vi.mock('../encryption/e2ee', () => ({
  generateKeyPair: () => ({
    publicKey: new Uint8Array(32),
    secretKey: new Uint8Array(32)
  }),
  deriveSharedKey: () => new Uint8Array(32),
  publicKeyFromBase64: () => new Uint8Array(32),
  publicKeyToBase64: () => 'client-public-key',
  encrypt: (plaintext: string) => `encrypted:${plaintext}`,
  decrypt: (raw: string) => raw.replace(/^encrypted:/, ''),
  decryptBytes: (bytes: Uint8Array) => bytes
}))

vi.mock('../connection/mobile-runtime-capability-negotiation', () => ({
  negotiateMobileRuntimeCapabilities: (args: { onReady: () => void }) => args.onReady()
}))

const LAN = 'ws://192.168.1.5:6768'
const TAILSCALE = 'ws://100.101.1.2:6768'

class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSED = 3

  readonly CONNECTING = MockWebSocket.CONNECTING
  readonly OPEN = MockWebSocket.OPEN
  readonly CLOSED = MockWebSocket.CLOSED

  readyState = MockWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onclose: ((event?: { code?: number }) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  private closeCode: number | undefined

  close = vi.fn(() => {
    if (this.readyState === MockWebSocket.CLOSED) {
      return
    }
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.({ code: this.closeCode })
  })

  constructor(readonly endpoint: string) {
    sockets.push(this)
  }

  send(): void {}

  open(): void {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: payload })
  }

  fail(closeCode?: number): void {
    this.closeCode = closeCode
    this.close()
  }
}

const sockets: MockWebSocket[] = []
const originalWebSocket = globalThis.WebSocket

function authenticate(socket: MockWebSocket): void {
  socket.open()
  socket.receive(JSON.stringify({ type: 'e2ee_ready' }))
  socket.receive('encrypted:{"type":"e2ee_authenticated"}')
}

describe('direct rpc client endpoint fallback', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    sockets.length = 0
    // oxlint-disable-next-line typescript/consistent-assertions -- SAFETY: socket fixture supplies the fields the real client consumes.
    globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket
  })

  afterEach(() => {
    vi.useRealTimers()
    globalThis.WebSocket = originalWebSocket
  })

  it('rotates to Tailscale immediately when a pre-auth LAN dial fails', () => {
    const connected: string[] = []
    const client = connect(LAN, 'token', 'server-key', {
      directEndpoints: [TAILSCALE],
      onEndpointConnected: (endpoint) => connected.push(endpoint)
    })
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN])

    sockets[0]!.fail()
    // No backoff elapsed: the next candidate dials at once.
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN, TAILSCALE])
    expect(client.getState()).toBe('connecting')

    const tailscale = sockets[1]!
    authenticate(tailscale)
    expect(client.getState()).toBe('connected')
    expect(client.getActiveEndpoint?.()).toBe(TAILSCALE)
    expect(client.getActivePath?.()).toBe('tailscale')
    expect(connected).toEqual([TAILSCALE])
    client.close()
  })

  it('times out a black-holed LAN in 3s, Tailscale in 5s, then re-dials preferred at backoff', async () => {
    const client = connect(LAN, 'token', 'server-key', { directEndpoints: [TAILSCALE] })

    await vi.advanceTimersByTimeAsync(2_999)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN])

    await vi.advanceTimersByTimeAsync(1)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN, TAILSCALE])
    expect(client.getState()).toBe('connecting')

    await vi.advanceTimersByTimeAsync(4_999)
    expect(sockets).toHaveLength(2)

    await vi.advanceTimersByTimeAsync(1)
    expect(client.getState()).toBe('reconnecting')

    // All candidates failed, so normal reconnect backoff starts again at the preferred route.
    await vi.advanceTimersByTimeAsync(500)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN, TAILSCALE, LAN])
    client.close()
  })

  it('keeps the endpoint that answered first when reconnecting after a live drop', async () => {
    const client = connect(LAN, 'token', 'server-key', { directEndpoints: [TAILSCALE] })
    sockets[0]!.fail()
    const tailscale = sockets[1]!
    authenticate(tailscale)
    expect(client.getState()).toBe('connected')

    // A live drop waits for backoff instead of rotating immediately.
    tailscale.fail()
    expect(sockets).toHaveLength(2)
    expect(client.getState()).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(500)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN, TAILSCALE, TAILSCALE])
    client.close()
  })

  it('does not rotate candidates after an auth rejection (4001)', async () => {
    const client = connect(LAN, 'token', 'server-key', { directEndpoints: [TAILSCALE] })
    sockets[0]!.fail(4001)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN])
    expect(client.getState()).toBe('reconnecting')

    await vi.advanceTimersByTimeAsync(500)
    expect(sockets.map((socket) => socket.endpoint)).toEqual([LAN, LAN])
    client.close()
  })
})
