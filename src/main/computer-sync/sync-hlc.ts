import type { SyncHlc } from '../../shared/computer-sync/computer-sync-protocol'

/** Total order over hybrid logical clocks: wall time, then counter, then device id. */
export function compareHlc(left: SyncHlc, right: SyncHlc): number {
  if (left.t !== right.t) {
    return left.t < right.t ? -1 : 1
  }
  if (left.c !== right.c) {
    return left.c < right.c ? -1 : 1
  }
  if (left.d === right.d) {
    return 0
  }
  return left.d < right.d ? -1 : 1
}

/** A new local version, always greater than every version seen so far. */
export function nextHlc(last: SyncHlc | null, deviceId: string, now: number): SyncHlc {
  if (!last || now > last.t) {
    return { t: now, c: 0, d: deviceId }
  }
  return { t: last.t, c: last.c + 1, d: deviceId }
}

export function maxHlc(left: SyncHlc | null, right: SyncHlc | null): SyncHlc | null {
  if (!left) {
    return right
  }
  if (!right) {
    return left
  }
  return compareHlc(left, right) >= 0 ? left : right
}
