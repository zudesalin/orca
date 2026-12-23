import {
  COMPUTER_SYNC_TOMBSTONE_TTL_MS,
  type ComputerSyncKind
} from '../../shared/computer-sync/computer-sync-protocol'
import { appendSyncLog, type ComputerSyncState, type StoredSyncRecord } from './sync-state'
import { COMPUTER_SYNC_KIND_PRIORITY } from './sync-engine'
import type { ComputerSyncAdapter, SyncApplyResult } from './sync-adapter'

export function pendingApplyRecords(state: ComputerSyncState): StoredSyncRecord[] {
  return Object.values(state.records)
    .filter((record) => record.pendingApply || record.unmapped === true)
    .sort(
      (left, right) =>
        COMPUTER_SYNC_KIND_PRIORITY[left.kind] - COMPUTER_SYNC_KIND_PRIORITY[right.kind] ||
        (left.key < right.key ? -1 : left.key > right.key ? 1 : 0)
    )
}

export function recordApplyResult(
  state: ComputerSyncState,
  record: StoredSyncRecord,
  result: SyncApplyResult,
  now: number
): void {
  const stored = state.records[record.key]
  if (!stored) {
    return
  }
  const before = `${stored.pendingApply}|${stored.localPresent}|${stored.unmapped === true}|${stored.deleted === true}`
  stored.pendingApply = false
  if (result === 'applied') {
    stored.localPresent = stored.deleted !== true
    stored.unmapped = undefined
  } else if (result === 'removed') {
    stored.localPresent = false
    stored.unmapped = undefined
  } else if (result === 'unmapped') {
    stored.localPresent = false
    stored.unmapped = true
  } else {
    // 'skipped': this computer keeps its own value and never tombstones the remote record.
    stored.localPresent = false
    stored.unmapped = undefined
  }
  const after = `${stored.pendingApply}|${stored.localPresent}|${stored.unmapped === true}|${stored.deleted === true}`
  if (before !== after) {
    stored.updatedAt = now
  }
}

/** Writes every pending remote record, parents first. A failing adapter leaves the record pending. */
export async function applyPending(
  state: ComputerSyncState,
  adapters: ReadonlyMap<ComputerSyncKind, ComputerSyncAdapter>,
  now: number
): Promise<{ applied: number; failed: number }> {
  let applied = 0
  let failed = 0
  for (const record of pendingApplyRecords(state)) {
    const adapter = adapters.get(record.kind)
    if (!adapter) {
      recordApplyResult(state, record, 'unmapped', now)
      continue
    }
    try {
      const result = await adapter.apply(record)
      recordApplyResult(state, record, result, now)
      if (result === 'applied' || result === 'removed') {
        applied += 1
      }
    } catch (error) {
      failed += 1
      const message = error instanceof Error ? error.message : String(error)
      appendSyncLog(state, 'error', `Applying ${record.key} failed: ${message}`, now)
    }
  }
  return { applied, failed }
}

/** Drops tombstones old enough that every paired computer has acknowledged them. */
export function pruneTombstones(state: ComputerSyncState, now: number): number {
  const peers = Object.values(state.peers)
  let removed = 0
  for (const [key, record] of Object.entries(state.records)) {
    if (!record.deleted) {
      continue
    }
    if (now - record.version.t < COMPUTER_SYNC_TOMBSTONE_TTL_MS) {
      continue
    }
    const acknowledged = peers.every(
      (peer) => peer.syncedOnce && peer.sentThroughSeq >= record.changeSeq
    )
    if (!acknowledged) {
      continue
    }
    delete state.records[key]
    removed += 1
  }
  return removed
}
