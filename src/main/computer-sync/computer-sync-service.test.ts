import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  COMPUTER_SYNC_EXCHANGE_METHOD,
  COMPUTER_SYNC_PROTOCOL_VERSION,
  type ComputerSyncExchangeParams
} from '../../shared/computer-sync/computer-sync-protocol'
import type {
  OrchestrationEnvironmentTransport,
  OrchestrationWorkerServer
} from '../runtime/orchestration/federation/environment-transport'
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { ComputerSyncService } from './computer-sync-service'
import { SessionArchiveStore } from './session-archive-store'
import { createTestSyncStore, makeTestBot, type TestSyncStore } from './computer-sync-test-fixture'

function makeService(options: {
  name: string
  store: TestSyncStore
  directory: string
  transport: () => OrchestrationEnvironmentTransport | null
  now: () => number
}): ComputerSyncService {
  return new ComputerSyncService({
    store: options.store.store,
    transport: options.transport,
    sessionStore: new SessionArchiveStore(join(options.directory, 'computer-sync', 'sessions')),
    paths: {
      profileDirectory: () => options.directory,
      botsRoot: () => join(options.directory, 'bots'),
      botItemsFile: () => join(options.directory, 'bot-items.sqlite'),
      agentSessionDbFile: () => join(options.directory, 'agent-session-domain.db')
    },
    deviceName: () => options.name,
    now: options.now,
    log: () => undefined,
    pollIntervalMs: 60_000,
    writeDebounceMs: 10_000
  })
}

describe('computer sync service', () => {
  it('syncs both directions through a paired client exchange with status and logging', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-service-'))
    try {
      let now = 10_000
      const clock = (): number => now
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      storeA.setSettings({ crossComputerSyncEnabled: true, theme: 'light' })
      storeB.setSettings({ crossComputerSyncEnabled: true, theme: 'light' })
      storeA.botList.push(makeTestBot({ id: 'bot-a', name: 'Bot A', folder: 'bot-a' }))
      storeB.botList.push(makeTestBot({ id: 'bot-b', name: 'Bot B', folder: 'bot-b' }))

      let serviceA: ComputerSyncService
      const serverA: OrchestrationWorkerServer = {
        environmentId: 'env-a',
        name: 'Computer A',
        peerFingerprint: 'peer-a',
        pairingRevision: 1
      }
      const transportB: OrchestrationEnvironmentTransport = {
        resolve: (): OrchestrationWorkerServer => serverA,
        list: async () => [{ environmentId: 'env-a', name: 'Computer A' }],
        hasEnvironment: () => true,
        call: async (_selector, method, rawParams) => {
          if (method !== COMPUTER_SYNC_EXCHANGE_METHOD) {
            return {
              id: 'call',
              ok: false,
              error: { code: 'unknown_method', message: `Unexpected method ${method}` }
            }
          }
          const result = await serviceA.handleExchange(rawParams as ComputerSyncExchangeParams)
          const response: RuntimeRpcResponse<unknown> = {
            id: 'call',
            ok: true,
            result,
            _meta: { runtimeId: 'runtime-a' }
          }
          return response
        }
      }
      serviceA = makeService({
        name: 'Computer A',
        store: storeA,
        directory: join(dir, 'profile-a'),
        transport: () => null,
        now: clock
      })
      const serviceB = makeService({
        name: 'Computer B',
        store: storeB,
        directory: join(dir, 'profile-b'),
        transport: () => transportB,
        now: clock
      })

      const initialStatus = await serviceB.getStatus()
      expect(initialStatus).toMatchObject({ enabled: true, syncing: false, recordCount: 0 })

      // A reconciles its local data (the server side runs the same loop with no paired servers).
      await serviceA.syncNow(true)
      now += 1_000
      const firstB = await serviceB.syncNow(true)

      expect(storeB.botList.map((bot) => bot.name).sort()).toEqual(['Bot A', 'Bot B'])
      expect(storeA.botList.map((bot) => bot.name).sort()).toEqual(['Bot A', 'Bot B'])
      const botsRootB = join(dir, 'profile-b', 'bots')
      expect(storeB.botList.find((bot) => bot.id === 'bot-a')?.folder).toBe('bot-a')
      expect(
        storeB.folderWorkspaces.some(
          (workspace) => workspace.folderPath === join(botsRootB, 'bot-a')
        )
      ).toBe(true)
      expect(firstB.lastSyncAt).toBe(now)
      expect(firstB.peers).toHaveLength(1)
      expect(firstB.peers[0]).toMatchObject({ environmentId: 'env-a', name: 'Computer A' })
      expect(firstB.peers[0]?.deviceId).toBe((await serviceA.getStatus()).deviceId)
      expect(firstB.recentLog.some((line) => line.includes('Synced with'))).toBe(true)

      const statusA = await serviceA.getStatus()
      expect(statusA.lastServedAt).toBeDefined()
      expect(statusA.lastServedPeerName).toBe('Computer B')
      expect(statusA.peers).toHaveLength(0)
      expect(statusA.recentLog.some((line) => line.includes('Served Computer B'))).toBe(true)

      // A changes a setting: its own round records it, B pulls it on the next exchange.
      now += 1_000
      storeA.setSettings({ theme: 'dark' })
      await serviceA.syncNow(true)
      now += 1_000
      await serviceB.syncNow(true)
      expect(storeB.settings.theme).toBe('dark')
      expect(storeA.settings.theme).toBe('dark')

      // B edits a bot: the change reaches A through the request half of the exchange.
      now += 1_000
      const botB = storeB.botList.find((bot) => bot.id === 'bot-b')
      if (botB) {
        botB.name = 'Bot B Edited'
      }
      await serviceB.syncNow(true)
      expect(storeA.botList.find((bot) => bot.id === 'bot-b')?.name).toBe('Bot B Edited')

      // Deleting on B removes it on A via the tombstone in B's request.
      now += 1_000
      const index = storeB.botList.findIndex((bot) => bot.id === 'bot-b')
      if (index !== -1) {
        storeB.botList.splice(index, 1)
      }
      await serviceB.syncNow(true)
      expect(storeA.botList.some((bot) => bot.id === 'bot-b')).toBe(false)

      // Turning sync off on A refuses exchanges; B records the peer error.
      storeA.setSettings({ crossComputerSyncEnabled: false })
      now += 1_000
      await serviceB.syncNow(true)
      await expect(
        serviceA.handleExchange({
          protocolVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
          deviceId: 'dev-b',
          since: 0,
          full: true,
          records: []
        })
      ).rejects.toThrow(/computer_sync_disabled/u)
      const afterDisable = await serviceB.getStatus()
      expect(afterDisable.peers[0]?.lastError).toContain('computer_sync_disabled')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
