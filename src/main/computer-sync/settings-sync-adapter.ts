import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  SAFE_SETTING_KEYS,
  isSyncableSettingKey,
  parseSettingSyncKey,
  sanitizeSettingValue,
  settingSyncKey
} from '../../shared/computer-sync/computer-sync-settings-scope'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import { canonicalJson } from './sync-record'

function valueFromPayload(payload: unknown): { ok: true; value: unknown } | { ok: false } {
  if (typeof payload !== 'object' || payload === null || !('value' in payload)) {
    return { ok: false }
  }
  return { ok: true, value: (payload as { value: unknown }).value }
}

/** Appearance and behaviour preferences on the allowlist; machine paths, accounts and secrets never. */
export function createSettingsSyncAdapter(store: RuntimeStore | null): ComputerSyncAdapter {
  return {
    kind: 'setting',
    async snapshot(): Promise<SnapshotRecord[]> {
      const settings = store?.getSettings?.()
      if (!settings) {
        return []
      }
      const records: SnapshotRecord[] = []
      const source = settings as unknown as Record<string, unknown>
      for (const key of SAFE_SETTING_KEYS) {
        if (!isSyncableSettingKey(key)) {
          continue
        }
        const value = sanitizeSettingValue(key, source[key])
        if (value === undefined) {
          continue
        }
        records.push({ key: settingSyncKey(key), kind: 'setting', payload: { value } })
      }
      return records
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const key = parseSettingSyncKey(record.key)
      if (!key || !isSyncableSettingKey(key)) {
        return 'skipped'
      }
      // A tombstone never resets a preference to a default; the other computer keeps its value.
      if (record.deleted) {
        return 'skipped'
      }
      const payload = valueFromPayload(record.payload)
      if (!payload.ok) {
        return 'skipped'
      }
      const value = sanitizeSettingValue(key, payload.value)
      if (value === undefined) {
        return 'skipped'
      }
      if (!store?.getSettings || !store.updateSettings) {
        return 'unmapped'
      }
      const current = (store.getSettings() as unknown as Record<string, unknown>)[key]
      if (canonicalJson(current) === canonicalJson(value)) {
        return 'applied'
      }
      const patch: Partial<GlobalSettings> = {}
      Object.assign(patch, { [key]: value })
      store.updateSettings(patch, { notifyListeners: true })
      const readBack = (store.getSettings() as unknown as Record<string, unknown>)[key]
      return canonicalJson(readBack) === canonicalJson(value) ? 'applied' : 'skipped'
    }
  }
}
