import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  projectHostOwnedSettings,
  readHostOwnedSetting,
  resolveHostOwnedSetting
} from '../../shared/settings/host-owned-settings'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('auto-compact threshold setting', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-auto-compact-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('defaults off and reports a saved threshold as host-writable', () => {
    expect(resolveHostOwnedSetting({}, 'nativeChatAutoCompactThresholdPercent')).toBe(0)
    expect(
      readHostOwnedSetting(
        { nativeChatAutoCompactThresholdPercent: 80 },
        'nativeChatAutoCompactThresholdPercent'
      )
    ).toBe(80)
    expect(
      readHostOwnedSetting(
        { nativeChatAutoCompactThresholdPercent: 100 },
        'nativeChatAutoCompactThresholdPercent'
      )
    ).toBeUndefined()
    const projected = projectHostOwnedSettings({ nativeChatAutoCompactThresholdPercent: 70 })
    expect(projected.nativeChatAutoCompactThresholdPercent).toBe(70)
    expect(projected.hostSettingWrites).toContain('nativeChatAutoCompactThresholdPercent')
  })

  it('persists the threshold across store reopen', async () => {
    writeDataFile({
      schemaVersion: 1,
      settings: { nativeChatAutoCompactThresholdPercent: 75 }
    })
    const first = createStore()
    expect(first.getSettings().nativeChatAutoCompactThresholdPercent).toBe(75)
    first.updateSettings({ nativeChatAutoCompactThresholdPercent: 65 })
    expect(first.getSettings().nativeChatAutoCompactThresholdPercent).toBe(65)
    await first.flushAsync()
    await closeTestStores()
    const reopened = createStore()
    expect(reopened.getSettings().nativeChatAutoCompactThresholdPercent).toBe(65)
  })
})
