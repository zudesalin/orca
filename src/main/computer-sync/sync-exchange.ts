import {
  COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE,
  COMPUTER_SYNC_PROTOCOL_VERSION,
  type ComputerSyncExchangeParams,
  type ComputerSyncExchangeResult,
  type ComputerSyncExchangeStats,
  type SyncRecord
} from '../../shared/computer-sync/computer-sync-protocol'
import { toWireRecord } from './sync-record'
import {
  appendSyncLog,
  type ComputerSyncState,
  type StoredSyncRecord,
  type SyncPeerCursor
} from './sync-state'
import { mergeIncoming, type MergeIncomingResult } from './sync-engine'

function newPeer(environmentId: string, name?: string): SyncPeerCursor {
  return {
    environmentId,
    ...(name ? { name } : {}),
    remoteCursor: 0,
    sentThroughSeq: 0,
    syncedOnce: false,
    failures: 0
  }
}

export type PreparedExchangeRequest = {
  params: ComputerSyncExchangeParams
  capturedSeq: number
  throughSeq: number
  sentCount: number
}

export function prepareExchangeRequest(
  state: ComputerSyncState,
  environmentId: string,
  serverName: string | undefined,
  now: number
): PreparedExchangeRequest {
  const peer = (state.peers[environmentId] ??= newPeer(environmentId, serverName))
  if (serverName) {
    peer.name = serverName
  }
  const full = !peer.syncedOnce
  const since = full ? 0 : peer.remoteCursor
  const capturedSeq = state.changeSeq
  const candidates = Object.values(state.records)
    .filter(
      (record) =>
        record.changeSeq > peer.sentThroughSeq &&
        (peer.deviceId === undefined || record.originDeviceId !== peer.deviceId)
    )
    .sort((left, right) => left.changeSeq - right.changeSeq)
  const included = candidates.slice(0, COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE)
  const throughSeq =
    included.length < candidates.length
      ? (included.at(-1)?.changeSeq ?? peer.sentThroughSeq)
      : capturedSeq
  if (peer.lastExchangeAt === undefined) {
    peer.lastExchangeAt = now
  }
  return {
    params: {
      protocolVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
      deviceId: state.deviceId,
      ...(state.deviceName ? { deviceName: state.deviceName } : {}),
      since,
      full,
      records: included.map(toWireRecord)
    },
    capturedSeq,
    throughSeq,
    sentCount: included.length
  }
}

type RecordFingerprint = (record: SyncRecord | StoredSyncRecord) => string

const recordFingerprint: RecordFingerprint = (record) =>
  `${record.key}\u0000${record.version.t}\u0000${record.version.c}\u0000${record.version.d}\u0000${record.hash}`

/**
 * Answers an exchange from a paired computer: merges what it sent, then returns every record it has
 * not seen yet that was not originally authored by it. Records it just sent us are never echoed.
 */
export function handleExchange(
  state: ComputerSyncState,
  params: ComputerSyncExchangeParams,
  now: number
): ComputerSyncExchangeResult {
  if (params.deviceId === state.deviceId) {
    throw new Error('computer_sync_loop')
  }
  const merge = mergeIncoming(state, params.records, params.deviceId, now)
  const effectiveSince = params.full ? 0 : params.since
  const requestFingerprints = new Set(params.records.map(recordFingerprint))
  const candidates = Object.values(state.records)
    .filter(
      (record) =>
        record.changeSeq > effectiveSince &&
        record.originDeviceId !== params.deviceId &&
        !requestFingerprints.has(recordFingerprint(record))
    )
    .sort((left, right) => left.changeSeq - right.changeSeq)

  const candidateKeys = new Set(candidates.map((record) => record.key))
  const overrides = merge.overrides.filter(
    (record) =>
      record.version.d !== params.deviceId &&
      !candidateKeys.has(record.key) &&
      !requestFingerprints.has(recordFingerprint(record))
  )
  const max = COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE
  const includedOverrides = overrides.slice(0, max)
  const includedCandidates = candidates.slice(0, Math.max(0, max - includedOverrides.length))
  const truncated = includedCandidates.length < candidates.length
  const records = [...includedOverrides, ...includedCandidates.map(toWireRecord)]
  const cursor = truncated
    ? (includedCandidates.at(-1)?.changeSeq ?? effectiveSince)
    : state.changeSeq

  const stats: ComputerSyncExchangeStats = {
    received: params.records.length,
    accepted: merge.accepted,
    conflicts: merge.conflicts,
    rejected: merge.rejected,
    sent: records.length
  }
  state.lastServedAt = now
  state.lastServedPeerName = params.deviceName ?? params.deviceId
  appendSyncLog(
    state,
    'info',
    `Served ${state.lastServedPeerName}: sent ${records.length}, received ${stats.received}, accepted ${stats.accepted}${stats.conflicts ? `, conflicts ${stats.conflicts}` : ''}${stats.rejected ? `, rejected ${stats.rejected}` : ''}`,
    now
  )
  return {
    protocolVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
    deviceId: state.deviceId,
    ...(state.deviceName ? { deviceName: state.deviceName } : {}),
    cursor,
    records,
    stats
  }
}

export function applyExchangeResult(
  state: ComputerSyncState,
  environmentId: string,
  request: Pick<PreparedExchangeRequest, 'throughSeq' | 'sentCount'>,
  result: ComputerSyncExchangeResult,
  now: number
): MergeIncomingResult {
  const merge = mergeIncoming(state, result.records, result.deviceId, now)
  const peer = (state.peers[environmentId] ??= newPeer(environmentId))
  if (result.deviceName) {
    peer.name = result.deviceName
  } else if (!peer.name) {
    peer.name = result.deviceId
  }
  peer.deviceId = result.deviceId
  peer.remoteCursor = result.cursor
  peer.sentThroughSeq = Math.max(peer.sentThroughSeq, request.throughSeq)
  peer.syncedOnce = true
  peer.lastExchangeAt = now
  peer.lastSuccessAt = now
  peer.lastError = undefined
  peer.lastSent = request.sentCount
  peer.lastReceived = result.records.length
  peer.failures = 0
  state.lastSyncAt = now
  state.lastError = undefined
  appendSyncLog(
    state,
    'info',
    `Synced with ${peer.name}: sent ${request.sentCount}, received ${result.records.length}, accepted ${merge.accepted}${merge.conflicts ? `, conflicts ${merge.conflicts}` : ''}${merge.rejected ? `, rejected ${merge.rejected}` : ''}`,
    now
  )
  return merge
}

export function recordPeerFailure(
  state: ComputerSyncState,
  environmentId: string,
  serverName: string | undefined,
  error: unknown,
  now: number
): void {
  const peer = (state.peers[environmentId] ??= newPeer(environmentId, serverName))
  if (serverName) {
    peer.name = serverName
  }
  peer.failures += 1
  peer.lastExchangeAt = now
  const message = error instanceof Error ? error.message : String(error)
  peer.lastError = message.slice(0, 500)
  state.lastError = peer.lastError
  appendSyncLog(state, 'error', `Sync with ${peer.name ?? environmentId} failed: ${message}`, now)
}

export function createPeerCursor(environmentId: string, name?: string): SyncPeerCursor {
  return newPeer(environmentId, name)
}
