import { createHash } from 'node:crypto'
import type { SyncHlc, SyncRecord } from '../../shared/computer-sync/computer-sync-protocol'
import type { StoredSyncRecord } from './sync-state'

/** Stable JSON: object keys sorted, undefined object fields omitted, arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) {
    return 'null'
  }
  if (typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null'
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** Hash of everything a record carries besides its version and local bookkeeping. */
export function wireRecordHash(
  record: Pick<SyncRecord, 'key' | 'kind' | 'deleted' | 'payload'>
): string {
  const body = record.deleted
    ? { key: record.key, kind: record.kind, deleted: true }
    : { key: record.key, kind: record.kind, payload: record.payload ?? null }
  return sha256Hex(canonicalJson(body))
}

export function toWireRecord(stored: StoredSyncRecord): SyncRecord {
  const base = {
    key: stored.key,
    kind: stored.kind,
    version: stored.version,
    hash: stored.hash
  }
  return stored.deleted ? { ...base, deleted: true } : { ...base, payload: stored.payload ?? null }
}

export function sameVersion(left: SyncHlc, right: SyncHlc): boolean {
  return left.t === right.t && left.c === right.c && left.d === right.d
}
