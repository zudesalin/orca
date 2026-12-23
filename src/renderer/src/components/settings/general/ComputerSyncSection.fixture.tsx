import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ComputerSyncStatus } from '../../../../../shared/computer-sync/computer-sync-protocol'
import type {
  SessionArchive,
  SessionArchiveSummary
} from '../../../../../shared/computer-sync/computer-sync-session'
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

const chatSummary: SessionArchiveSummary = {
  sessionId: 'c8e7e389-3dec-400f-9f33-a69857715ec4',
  snapshotHash: 'b'.repeat(64),
  totalParts: 2,
  itemCount: 4,
  botId: '969e4f3b-b984-4401-b5ec-096f970b0570',
  botName: 'Orca',
  title: 'Home · skill update',
  agent: 'grok',
  createdAt: NOW - 3_600_000,
  updatedAt: NOW - 60_000,
  lastActivityAt: NOW - 60_000,
  capturedAt: NOW - 30_000,
  sourceDeviceName: 'zzz'
}

const chatArchive: SessionArchive = {
  ...chatSummary,
  items: [
    {
      id: 'item-1',
      kind: 'message',
      role: 'user',
      at: NOW - 3_600_000,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'Update the stock-master skill from the tarball.' }]
      }
    },
    {
      id: 'item-2',
      kind: 'message',
      role: 'reasoning',
      at: NOW - 3_599_000,
      body: {
        kind: 'message',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Compare the installed folder with the tarball first.' }]
      }
    },
    {
      id: 'item-3',
      kind: 'tool-call',
      role: null,
      at: NOW - 3_598_000,
      body: {
        kind: 'tool-call',
        name: 'run_terminal_command',
        state: 'completed',
        exitCode: 0,
        input: { variant: 'Bash', command: 'tar -tzf D:\\skill\\stock-master.tar.gz' }
      }
    },
    {
      id: 'item-4',
      kind: 'message',
      role: 'assistant',
      at: NOW - 3_597_000,
      body: {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'The skill is updated and its git history is kept.' }]
      }
    }
  ]
}

function stubRuntime(
  status: ComputerSyncStatus,
  sessions: SessionArchiveSummary[] = [],
  archive: SessionArchive | null = null
): void {
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (request: { method: string; params?: unknown }) => {
      if (request.method === 'computerSync.syncNow') {
        return { ok: true, result: { ...status, lastSyncAt: NOW, syncing: false } }
      }
      if (request.method === 'computerSync.sessions') {
        return { ok: true, result: { sessions } }
      }
      if (request.method === 'computerSync.session') {
        const sessionId = (request.params as { sessionId?: string } | undefined)?.sessionId
        return { ok: true, result: { session: archive?.sessionId === sessionId ? archive : null } }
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

export const withSyncedChat = defineFixture({
  width: 816,
  setup: () => stubRuntime(enabledStatus, [chatSummary], chatArchive),
  render: () => <ComputerSyncSection settings={settings} updateSettings={() => undefined} />
})

export const chatOpened = defineFixture({
  width: 816,
  setup: () => stubRuntime(enabledStatus, [chatSummary], chatArchive),
  render: () => <ComputerSyncSection settings={settings} updateSettings={() => undefined} />,
  interact: async (frame) => {
    const button = Array.from(frame.querySelectorAll('button')).find((entry) =>
      entry.textContent?.includes('Home · skill update')
    )
    button?.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})
