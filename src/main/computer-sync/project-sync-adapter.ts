import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  parseProjectSyncKey,
  projectSyncKey,
  sanitizeProjectForSync
} from '../../shared/computer-sync/computer-sync-scope'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import { canonicalJson } from './sync-record'

type SyncedProjectFields = {
  displayName: string
  badgeColor: string
  repoIcon?: unknown
  shortCode?: string
}

function parseFields(payload: unknown): SyncedProjectFields | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const source = payload as Record<string, unknown>
  if (typeof source.displayName !== 'string' || typeof source.badgeColor !== 'string') {
    return null
  }
  return {
    displayName: source.displayName,
    badgeColor: source.badgeColor,
    ...(source.repoIcon ? { repoIcon: source.repoIcon } : {}),
    ...(typeof source.shortCode === 'string' && source.shortCode.length > 0
      ? { shortCode: source.shortCode }
      : {})
  }
}

/**
 * Project names, badges and icons by project id. A project this computer has never set up stays
 * unmapped; deletion never removes a local project or its files.
 */
export function createProjectSyncAdapter(store: RuntimeStore | null): ComputerSyncAdapter {
  return {
    kind: 'project',
    async snapshot(): Promise<SnapshotRecord[]> {
      const projects = store?.getProjects?.() ?? []
      const records: SnapshotRecord[] = []
      for (const project of projects) {
        const payload = sanitizeProjectForSync(project)
        if (!payload) {
          continue
        }
        records.push({ key: projectSyncKey(project.id), kind: 'project', payload })
      }
      return records
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const id = parseProjectSyncKey(record.key)
      if (!id) {
        return 'skipped'
      }
      if (record.deleted) {
        return 'skipped'
      }
      const fields = parseFields(record.payload)
      if (!fields) {
        return 'skipped'
      }
      if (!store?.getProjects || !store.updateProject) {
        return 'unmapped'
      }
      const project = store.getProjects().find((entry) => entry.id === id)
      if (!project) {
        return 'unmapped'
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repoIcon was validated when it was produced by sanitizeProjectForSync and is stored as an opaque appearance value.
      const updates = {
        ...fields,
        repoIcon: fields.repoIcon as typeof project.repoIcon | undefined
      }
      store.updateProject(id, updates)
      const updated = store.getProjects().find((entry) => entry.id === id)
      if (!updated) {
        return 'skipped'
      }
      const readBack = sanitizeProjectForSync(updated)
      return canonicalJson(readBack) === canonicalJson(record.payload) ? 'applied' : 'skipped'
    }
  }
}
