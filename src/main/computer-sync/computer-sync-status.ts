import {
  emptyComputerSyncStatus,
  type ComputerSyncStatus
} from '../../shared/computer-sync/computer-sync-protocol'
import type { ComputerSyncState } from './sync-state'

export function buildComputerSyncStatus(
  state: ComputerSyncState | null,
  options: { enabled: boolean; available: boolean; syncing: boolean }
): ComputerSyncStatus {
  if (!state) {
    return emptyComputerSyncStatus(options.enabled)
  }
  const records = Object.values(state.records)
  return {
    enabled: options.enabled,
    available: options.available,
    deviceId: state.deviceId,
    ...(state.deviceName ? { deviceName: state.deviceName } : {}),
    syncing: options.syncing,
    ...(state.lastSyncAt !== undefined ? { lastSyncAt: state.lastSyncAt } : {}),
    ...(state.lastServedAt !== undefined ? { lastServedAt: state.lastServedAt } : {}),
    ...(state.lastServedPeerName ? { lastServedPeerName: state.lastServedPeerName } : {}),
    ...(state.lastError ? { lastError: state.lastError } : {}),
    changeSeq: state.changeSeq,
    recordCount: records.length,
    pendingApply: records.filter((record) => record.pendingApply).length,
    unmappedCount: records.filter((record) => record.unmapped).length,
    peers: Object.values(state.peers).map((peer) => ({
      environmentId: peer.environmentId,
      name: peer.name ?? peer.environmentId,
      ...(peer.deviceId ? { deviceId: peer.deviceId } : {}),
      remoteCursor: peer.remoteCursor,
      sentThroughSeq: peer.sentThroughSeq,
      ...(peer.lastExchangeAt !== undefined ? { lastExchangeAt: peer.lastExchangeAt } : {}),
      ...(peer.lastSuccessAt !== undefined ? { lastSuccessAt: peer.lastSuccessAt } : {}),
      ...(peer.lastError ? { lastError: peer.lastError } : {}),
      ...(peer.lastSent !== undefined ? { lastSent: peer.lastSent } : {}),
      ...(peer.lastReceived !== undefined ? { lastReceived: peer.lastReceived } : {})
    })),
    recentLog: state.log.map(
      (entry) => `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.text}`
    )
  }
}
