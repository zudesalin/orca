import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  projectHostOwnedSettings,
  readHostOwnedSetting,
  resolveHostOwnedSetting
} from '#shared/settings/host-owned-settings'
import { closeTestStores, createStore, testState, writeDataFile } from './persistence-test-harness'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

describe('automatic backup settings', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-auto-backup-settings-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('defaults on at 03:00 and validates the daily time', () => {
    expect(resolveHostOwnedSetting({}, 'autoBackupEnabled')).toBe(true)
    expect(resolveHostOwnedSetting({}, 'autoBackupTime')).toBe('03:00')
    expect(readHostOwnedSetting({ autoBackupEnabled: false }, 'autoBackupEnabled')).toBe(false)
    expect(readHostOwnedSetting({ autoBackupTime: '21:45' }, 'autoBackupTime')).toBe('21:45')
    expect(readHostOwnedSetting({ autoBackupTime: '25:00' }, 'autoBackupTime')).toBeUndefined()
    expect(resolveHostOwnedSetting({ autoBackupTime: '25:00' }, 'autoBackupTime')).toBe('03:00')

    const projected = projectHostOwnedSettings({
      autoBackupEnabled: false,
      autoBackupTime: '04:30'
    })
    expect(projected.autoBackupEnabled).toBe(false)
    expect(projected.autoBackupTime).toBe('04:30')
    expect(projected.hostSettingWrites).toContain('autoBackupEnabled')
    expect(projected.hostSettingWrites).toContain('autoBackupTime')
  })

  it('persists the enabled switch and daily time across store reopen', async () => {
    writeDataFile({
      schemaVersion: 1,
      settings: { autoBackupEnabled: false, autoBackupTime: '21:15' }
    })
    const first = createStore()
    expect(first.getSettings().autoBackupEnabled).toBe(false)
    expect(first.getSettings().autoBackupTime).toBe('21:15')

    first.updateSettings({ autoBackupEnabled: true, autoBackupTime: '04:45' })
    expect(first.getSettings().autoBackupEnabled).toBe(true)
    expect(first.getSettings().autoBackupTime).toBe('04:45')
    await first.flushAsync()
    await closeTestStores()

    const reopened = createStore()
    expect(reopened.getSettings().autoBackupEnabled).toBe(true)
    expect(reopened.getSettings().autoBackupTime).toBe('04:45')
  })
})
