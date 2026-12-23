import {
  COMPUTER_SYNC_MAX_RECORD_BYTES,
  computerSyncKindForKey,
  type ComputerSyncKind,
  type SyncRecord
} from '../../shared/computer-sync/computer-sync-protocol'
import { compareHlc, maxHlc, nextHlc } from './sync-hlc'
import { canonicalJson, toWireRecord, wireRecordHash } from './sync-record'
import type { ComputerSyncState } from './sync-state'
import type { SnapshotRecord } from './sync-adapter'

export type SnapshotEntry = {
  kind: ComputerSyncKind
  payload: unknown
}

/** Parents before children: a bot before its home files and items, a project before its workspaces. */
export const COMPUTER_SYNC_KIND_PRIORITY: Record<ComputerSyncKind, number> = {
  bot: 0,
  'bot-home': 1,
  project: 2,
  worktree: 3,
  setting: 4,
  item: 5,
  session: 6
}

export function snapshotMap(records: readonly SnapshotRecord[]): Map<string, SnapshotEntry> {
  const map = new Map<string, SnapshotEntry>()
  for (const record of records) {
    map.set(record.key, { kind: record.kind, payload: record.payload })
  }
  return map
}

function stableJson(value: unknown): string {
  return canonicalJson(value)
}

function payloadTooLarge(payload: unknown): boolean {
  return Buffer.byteLength(stableJson(payload), 'utf8') > COMPUTER_SYNC_MAX_RECORD_BYTES
}

/**
 * Folds this computer's current data into the sync state. A live value whose hash changed or that
 * was deleted locally becomes a new local version; a value that only matches a remote version is
 * marked present without creating a change, so receiving a record never echoes it back.
 */
export function reconcileLocal(
  state: ComputerSyncState,
  snapshot: ReadonlyMap<string, SnapshotEntry>,
  now: number
): void {
  for (const [key, entry] of snapshot) {
    if (computerSyncKindForKey(key) !== entry.kind) {
      continue
    }
    // Oversized values stay local rather than producing a record the other side must reject.
    if (payloadTooLarge(entry.payload)) {
      continue
    }
    const existing = state.records[key]
    const hash = wireRecordHash({ key, kind: entry.kind, payload: entry.payload })
    if (!existing) {
      state.records[key] = {
        key,
        kind: entry.kind,
        version: nextHlc(state.lastHlc, state.deviceId, now),
        hash,
        payload: entry.payload,
        changeSeq: ++state.changeSeq,
        originDeviceId: state.deviceId,
        localPresent: true,
        pendingApply: false,
        updatedAt: now
      }
      state.lastHlc = state.records[key]!.version
      continue
    }
    // A remote value still waiting to be written must not be mistaken for a local edit.
    if (existing.pendingApply) {
      continue
    }
    if (existing.deleted || existing.kind !== entry.kind || existing.hash !== hash) {
      const version = nextHlc(state.lastHlc, state.deviceId, now)
      state.records[key] = {
        key,
        kind: entry.kind,
        version,
        hash,
        payload: entry.payload,
        changeSeq: ++state.changeSeq,
        originDeviceId: state.deviceId,
        localPresent: true,
        pendingApply: false,
        updatedAt: now
      }
      state.lastHlc = version
      continue
    }
    existing.localPresent = true
    existing.unmapped = undefined
    existing.updatedAt = now
  }

  for (const [key, existing] of Object.entries(state.records)) {
    if (snapshot.has(key) || existing.deleted || existing.pendingApply || existing.unmapped) {
      continue
    }
    // A remote value this computer chose not to keep locally (or never had) is not a local delete.
    if (!existing.localPresent && existing.originDeviceId !== state.deviceId) {
      continue
    }
    const version = nextHlc(state.lastHlc, state.deviceId, now)
    state.records[key] = {
      key,
      kind: existing.kind,
      version,
      hash: wireRecordHash({ key, kind: existing.kind, deleted: true }),
      deleted: true,
      changeSeq: ++state.changeSeq,
      originDeviceId: state.deviceId,
      localPresent: false,
      pendingApply: false,
      updatedAt: now
    }
    state.lastHlc = version
  }
}

export type MergeIncomingResult = {
  accepted: number
  conflicts: number
  rejected: number
  /** This computer's winning versions for incoming records that lost. */
  overrides: SyncRecord[]
}

function acceptIncoming(state: ComputerSyncState, record: SyncRecord, now: number): void {
  const existing = state.records[record.key]
  const sameLocalContent =
    existing &&
    !existing.deleted &&
    existing.localPresent &&
    existing.hash === record.hash &&
    record.deleted !== true
  const version = record.version
  if (record.deleted) {
    const hadLocal =
      existing !== undefined &&
      !existing.deleted &&
      (existing.localPresent || existing.pendingApply)
    state.records[record.key] = {
      key: record.key,
      kind: record.kind,
      version,
      hash: record.hash,
      deleted: true,
      changeSeq: ++state.changeSeq,
      originDeviceId: version.d,
      localPresent: hadLocal,
      pendingApply: hadLocal,
      updatedAt: now
    }
  } else {
    state.records[record.key] = {
      key: record.key,
      kind: record.kind,
      version,
      hash: record.hash,
      payload: record.payload,
      changeSeq: ++state.changeSeq,
      originDeviceId: version.d,
      localPresent: sameLocalContent === true,
      pendingApply: sameLocalContent !== true,
      updatedAt: now
    }
  }
  state.lastHlc = maxHlc(state.lastHlc, version)
}

/**
 * Merges records received from another computer. Newer HLC wins; equal HLC and different content
 * breaks the tie by hash, so both sides pick the same winner without talking again.
 */
export function mergeIncoming(
  state: ComputerSyncState,
  records: readonly SyncRecord[],
  _fromDeviceId: string,
  now: number
): MergeIncomingResult {
  let accepted = 0
  let conflicts = 0
  let rejected = 0
  const overrides = new Map<string, SyncRecord>()

  for (const record of records) {
    if (computerSyncKindForKey(record.key) !== record.kind) {
      rejected += 1
      continue
    }
    if (record.deleted !== true && record.payload === undefined) {
      rejected += 1
      continue
    }
    if (payloadTooLarge(record.payload ?? null)) {
      rejected += 1
      continue
    }
    if (wireRecordHash(record) !== record.hash) {
      rejected += 1
      continue
    }
    const existing = state.records[record.key]
    if (!existing) {
      acceptIncoming(state, record, now)
      overrides.delete(record.key)
      accepted += 1
      continue
    }
    const order = compareHlc(record.version, existing.version)
    if (order > 0) {
      acceptIncoming(state, record, now)
      overrides.delete(record.key)
      accepted += 1
      continue
    }
    if (order === 0 && record.hash === existing.hash) {
      // Duplicate or our own version coming back: nothing changed, so nothing is echoed.
      state.lastHlc = maxHlc(state.lastHlc, record.version)
      continue
    }
    conflicts += 1
    const incomingWins = order === 0 && record.hash > existing.hash
    if (incomingWins) {
      acceptIncoming(state, record, now)
      overrides.delete(record.key)
      accepted += 1
    } else {
      overrides.set(record.key, toWireRecord(existing))
    }
    state.lastHlc = maxHlc(state.lastHlc, record.version)
  }

  return { accepted, conflicts, rejected, overrides: [...overrides.values()] }
}
