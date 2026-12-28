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

describe('context-window size setting', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-context-window-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('defaults to following the model and accepts only 0 or bounded whole token counts', () => {
    expect(resolveHostOwnedSetting({}, 'nativeChatContextWindowSize')).toBe(0)
    expect(
      readHostOwnedSetting({ nativeChatContextWindowSize: 0 }, 'nativeChatContextWindowSize')
    ).toBe(0)
    expect(
      readHostOwnedSetting({ nativeChatContextWindowSize: 200_000 }, 'nativeChatContextWindowSize')
    ).toBe(200_000)
    expect(
      readHostOwnedSetting({ nativeChatContextWindowSize: 1_000 }, 'nativeChatContextWindowSize')
    ).toBe(1_000)
    expect(
      readHostOwnedSetting({ nativeChatContextWindowSize: 999 }, 'nativeChatContextWindowSize')
    ).toBeUndefined()
    expect(
      readHostOwnedSetting(
        { nativeChatContextWindowSize: 10_000_001 },
        'nativeChatContextWindowSize'
      )
    ).toBeUndefined()
    expect(
      readHostOwnedSetting(
        { nativeChatContextWindowSize: 200_000.5 },
        'nativeChatContextWindowSize'
      )
    ).toBeUndefined()
    const projected = projectHostOwnedSettings({ nativeChatContextWindowSize: 200_000 })
    expect(projected.nativeChatContextWindowSize).toBe(200_000)
    expect(projected.hostSettingWrites).toContain('nativeChatContextWindowSize')
  })

  it('persists the override and resets to the model default across store reopen', async () => {
    writeDataFile({
      schemaVersion: 1,
      settings: { nativeChatContextWindowSize: 500_000 }
    })
    const first = createStore()
    expect(first.getSettings().nativeChatContextWindowSize).toBe(500_000)
    first.updateSettings({ nativeChatContextWindowSize: 0 })
    expect(first.getSettings().nativeChatContextWindowSize).toBe(0)
    await first.flushAsync()
    await closeTestStores()
    const reopened = createStore()
    expect(reopened.getSettings().nativeChatContextWindowSize).toBe(0)
  })
})
