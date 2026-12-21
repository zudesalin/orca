import { describe, expect, it, vi } from 'vitest'
import type { WebSocket } from 'ws'
import { MISSED_PROBE_LIMIT, RemoteRuntimeServerHeartbeat } from './remote-runtime-server-heartbeat'
import { HEARTBEAT_INTERVAL_MS } from './ws-transport'

function fakeSocket() {
  return {
    ping: vi.fn(),
    terminate: vi.fn()
  } as unknown as WebSocket & {
    ping: ReturnType<typeof vi.fn>
    terminate: ReturnType<typeof vi.fn>
  }
}

function runSweeps(
  heartbeat: RemoteRuntimeServerHeartbeat,
  socket: WebSocket,
  count: number
): void {
  for (let i = 0; i < count; i += 1) {
    const sweep = (heartbeat as unknown as { sweep: (clients: Iterable<WebSocket>) => void }).sweep
    sweep.call(heartbeat, [socket])
  }
}

describe('RemoteRuntimeServerHeartbeat', () => {
  it('allows ~3 minutes of missed probes before reaping a high-latency socket', () => {
    expect(HEARTBEAT_INTERVAL_MS).toBe(30_000)
    expect(MISSED_PROBE_LIMIT).toBe(6)
    expect(HEARTBEAT_INTERVAL_MS * MISSED_PROBE_LIMIT).toBe(180_000)
  })

  it('does not reap until the missed-probe limit is reached', () => {
    const heartbeat = new RemoteRuntimeServerHeartbeat(30_000)
    const socket = fakeSocket()
    heartbeat.track(socket)

    runSweeps(heartbeat, socket, MISSED_PROBE_LIMIT - 1)
    expect(socket.terminate).not.toHaveBeenCalled()

    runSweeps(heartbeat, socket, 1)
    expect(socket.terminate).toHaveBeenCalledTimes(1)
  })

  it('a pong clears accumulated misses so slow links survive intermittent drops', () => {
    const heartbeat = new RemoteRuntimeServerHeartbeat(30_000)
    const socket = fakeSocket()
    heartbeat.track(socket)

    runSweeps(heartbeat, socket, MISSED_PROBE_LIMIT - 1)
    heartbeat.noteAlive(socket)
    // The next sweep consumes the pong and clears the count; the remaining sweeps add fresh misses.
    runSweeps(heartbeat, socket, MISSED_PROBE_LIMIT)
    expect(socket.terminate).not.toHaveBeenCalled()

    runSweeps(heartbeat, socket, 1)
    expect(socket.terminate).toHaveBeenCalledTimes(1)
  })

  it('keeps the configurable limit for callers that tighten it', () => {
    const heartbeat = new RemoteRuntimeServerHeartbeat(30_000, Date.now, 128, 2)
    const socket = fakeSocket()

    runSweeps(heartbeat, socket, 1)
    expect(socket.terminate).not.toHaveBeenCalled()
    runSweeps(heartbeat, socket, 1)
    expect(socket.terminate).toHaveBeenCalledTimes(1)
  })
})
