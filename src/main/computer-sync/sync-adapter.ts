import type { ComputerSyncKind } from '../../shared/computer-sync/computer-sync-protocol'
import type { StoredSyncRecord } from './sync-state'

/** 'unmapped': the local data this record refers to is not on this computer yet, retry next cycle. */
export type SyncApplyResult = 'applied' | 'removed' | 'unmapped' | 'skipped'

export type SnapshotRecord = {
  key: string
  kind: ComputerSyncKind
  payload: unknown
}

/** One data domain the sync engine reads from and writes to on this computer. */
export type ComputerSyncAdapter = {
  kind: ComputerSyncKind
  snapshot(): Promise<SnapshotRecord[]>
  apply(record: StoredSyncRecord): Promise<SyncApplyResult>
}
