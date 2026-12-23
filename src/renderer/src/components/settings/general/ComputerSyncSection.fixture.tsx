import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ComputerSyncStatus } from '../../../../../shared/computer-sync/computer-sync-protocol'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { ComputerSyncSection } from './ComputerSyncSection'

const NOW = Date.UTC(2026, 11, 22, 8, 0, 0)

const enabledStatus: ComputerSyncStatus = {
  enabled: true,
  available: true,
  deviceId: '7a7d6f5e-1111-4222-8333-944455556666',
  deviceName: 'Studio Laptop',
  syncing: false,
  lastSyncAt: NOW - 12_000,
  lastServedAt: NOW - 4_000,
  lastServedPeerName: 'zzz',
  changeSeq: 14,
  recordCount: 42,
  pendingApply: 0,
  unmappedCount: 1,
  peers: [
    {
      environmentId: 'env-zzz',
      name: 'zzz',
      deviceId: '99887766-1111-4222-8333-944455556666',
      remoteCursor: 11,
      sentThroughSeq: 14,
      lastExchangeAt: NOW - 12_000,
      lastSuccessAt: NOW - 12_000,
      lastSent: 3,
      lastReceived: 2
    }
  ],
  recentLog: [
    '2026-12-22T07:59:48.000Z [info] Synced with zzz: sent 3, received 2, accepted 2',
    '2026-12-22T07:59:36.000Z [info] Served zzz: sent 2, received 1, accepted 1'
  ]
}

function stubRuntime(status: ComputerSyncStatus): void {
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (request: { method: string }) => {
      if (request.method === 'computerSync.syncNow') {
        return { ok: true, result: { ...status, lastSyncAt: NOW, syncing: false } }
      }
      return { ok: true, result: status }
    }
  })
}

const settings = { ...getDefaultSettings('/home/fixture'), crossComputerSyncEnabled: true }

export const disabled = defineFixture({
  width: 816,
  setup: () => stubRuntime({ ...enabledStatus, enabled: false }),
  render: () => (
    <ComputerSyncSection
      settings={{ ...settings, crossComputerSyncEnabled: false }}
      updateSettings={() => undefined}
    />
  )
})

export const enabled = defineFixture({
  width: 816,
  setup: () => stubRuntime(enabledStatus),
  render: () => <ComputerSyncSection settings={settings} updateSettings={() => undefined} />
})

export const syncNowClicked = defineFixture({
  width: 816,
  setup: () => stubRuntime(enabledStatus),
  render: () => <ComputerSyncSection settings={settings} updateSettings={() => undefined} />,
  interact: (frame) => {
    const button = Array.from(frame.querySelectorAll('button')).find((entry) =>
      entry.textContent?.includes('Sync now')
    )
    button?.click()
  }
})
