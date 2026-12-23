import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  parseWorktreeSyncKey,
  sanitizeWorktreeMetaForSync,
  worktreeSyncKey
} from '../../shared/computer-sync/computer-sync-scope'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import { canonicalJson } from './sync-record'

function parseFields(payload: unknown): Partial<WorktreeMeta> | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const source = payload as Record<string, unknown>
  if (typeof source.displayName !== 'string') {
    return null
  }
  if (typeof source.comment !== 'string') {
    return null
  }
  const fields: Partial<WorktreeMeta> = {
    displayName: source.displayName,
    comment: source.comment,
    linkedIssue: typeof source.linkedIssue === 'number' ? source.linkedIssue : null,
    linkedPR: typeof source.linkedPR === 'number' ? source.linkedPR : null,
    linkedLinearIssue:
      typeof source.linkedLinearIssue === 'string' ? source.linkedLinearIssue : null,
    isPinned: source.isPinned === true,
    sortOrder: typeof source.sortOrder === 'number' ? source.sortOrder : 0
  }
  if (typeof source.displayNameIsPinned === 'boolean') {
    fields.displayNameIsPinned = source.displayNameIsPinned
  }
  if (source.suppressedGitHubPR === null || typeof source.suppressedGitHubPR === 'number') {
    fields.suppressedGitHubPR = source.suppressedGitHubPR
  }
  if (typeof source.manualOrder === 'number') {
    fields.manualOrder = source.manualOrder
  }
  if (typeof source.workspaceStatus === 'string') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspaceStatus is an opaque board id validated by the store when written.
    fields.workspaceStatus = source.workspaceStatus as WorktreeMeta['workspaceStatus']
  }
  return fields
}

function findLocalEntry(
  metaById: Record<string, WorktreeMeta>,
  instanceId: string
): { id: string; meta: WorktreeMeta } | null {
  for (const [id, meta] of Object.entries(metaById)) {
    if (meta.instanceId === instanceId) {
      return { id, meta }
    }
  }
  return null
}

/**
 * Workspace labels, pins, ordering and links, keyed by the immutable workspace instance id because
 * absolute paths differ between computers. Workspaces missing here stay unmapped; deletes are
 * skipped so another computer never removes local worktrees or their folders.
 */
export function createWorktreeSyncAdapter(store: RuntimeStore | null): ComputerSyncAdapter {
  return {
    kind: 'worktree',
    async snapshot(): Promise<SnapshotRecord[]> {
      const metaById = store?.getAllWorktreeMeta?.() ?? {}
      const records: SnapshotRecord[] = []
      for (const meta of Object.values(metaById)) {
        if (!meta.instanceId) {
          continue
        }
        const payload = sanitizeWorktreeMetaForSync(meta, meta.instanceId)
        if (!payload) {
          continue
        }
        records.push({ key: worktreeSyncKey(meta.instanceId), kind: 'worktree', payload })
      }
      return records
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const instanceId = parseWorktreeSyncKey(record.key)
      if (!instanceId) {
        return 'skipped'
      }
      if (record.deleted) {
        return 'skipped'
      }
      const fields = parseFields(record.payload)
      if (!fields) {
        return 'skipped'
      }
      if (!store?.getAllWorktreeMeta || !store.setWorktreeMeta) {
        return 'unmapped'
      }
      const entry = findLocalEntry(store.getAllWorktreeMeta(), instanceId)
      if (!entry) {
        return 'unmapped'
      }
      store.setWorktreeMeta(
        hostWorktreeTarget({ id: entry.id, hostId: LOCAL_EXECUTION_HOST_ID }),
        fields
      )
      const updated = findLocalEntry(store.getAllWorktreeMeta(), instanceId)
      if (!updated) {
        return 'skipped'
      }
      const readBack = sanitizeWorktreeMetaForSync(updated.meta, instanceId)
      return canonicalJson(readBack) === canonicalJson(record.payload) ? 'applied' : 'skipped'
    }
  }
}
