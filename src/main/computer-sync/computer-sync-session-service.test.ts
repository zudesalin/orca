import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  COMPUTER_SYNC_EXCHANGE_METHOD,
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

function seedChat(
  dbFile: string,
  options: { sessionId: string; workspaceId: string; title: string; messages: string[] }
): void {
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    const updatedAt = 1_700_000_000_000
    db.prepare(
      'INSERT OR REPLACE INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
    ).run(
      options.sessionId,
      JSON.stringify({
        schemaVersion: 2,
        sessionId: options.sessionId,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: options.workspaceId,
          workspaceKind: 'folder'
        },
        provider: 'grok',
        conversationName: options.title,
        createdAt: updatedAt - 1000,
        updatedAt,
        lease: {
          sessionId: options.sessionId,
          runtimeKind: 'native',
          runtimeFence: 2,
          handoffStage: null,
          provenHandleLinkId: null,
          ownerProcess: null,
          reservedSpawnToken: null,
          leaseDeadlineAt: 0,
          lastRenewedAt: 0,
          handoffOperationId: null,
          claimKeyId: 'key',
          claimStatus: 'released',
          unreconciled: false,
          deathEvidence: null
        }
      })
    )
    db.prepare(
      `INSERT OR REPLACE INTO journal_chat_state
         (session_id, workspace_id, epoch, last_sequence, last_activity_at)
       VALUES (?, ?, 'epoch-a', ?, ?)`
    ).run(options.sessionId, options.workspaceId, options.messages.length + 1, updatedAt)
    db.prepare('DELETE FROM journal_items WHERE session_id = ?').run(options.sessionId)
    const insert = db.prepare(
      `INSERT INTO journal_items
         (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          kind, message_role, hidden, root, payload_json)
       VALUES (?, 'epoch-a', ?, ?, 1, ?, 0, 1, 'message', ?, 0, 1, ?)`
    )
    options.messages.forEach((text, index) => {
      const itemId = `${options.sessionId}-item-${index}`
      insert.run(
        options.sessionId,
        itemId,
        index + 1,
        index + 1,
        index % 2 === 0 ? 'user' : 'assistant',
        JSON.stringify({
          itemId,
          revision: 1,
          sequence: index + 1,
          observedAt: updatedAt + index,
          body: {
            kind: 'message',
            role: index % 2 === 0 ? 'user' : 'assistant',
            blocks: [{ type: 'text', text }]
          }
        })
      )
    })
  } finally {
    db.close()
  }
}

function clearChat(dbFile: string, sessionId: string): void {
  const { db } = openJournalDomainDatabase(dbFile)
  db.prepare('DELETE FROM agent_session_records WHERE session_id = ?').run(sessionId)
  db.close()
}

function makeService(options: {
  name: string
  store: TestSyncStore
  directory: string
  dbFile: string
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
      agentSessionDbFile: () => options.dbFile
    },
    deviceName: () => options.name,
    now: options.now,
    log: () => undefined,
    pollIntervalMs: 60_000,
    writeDebounceMs: 10_000
  })
}

describe('computer sync service sessions', () => {
  it('moves completed bot chats both ways, updates them and propagates deletion', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-session-service-'))
    try {
      let now = 10_000
      const clock = (): number => now
      const profileA = join(dir, 'profile-a')
      const profileB = join(dir, 'profile-b')
      const dbA = join(dir, 'agent-session-a.db')
      const dbB = join(dir, 'agent-session-b.db')
      for (const dbFile of [dbA, dbB]) {
        openJournalDomainDatabase(dbFile).db.close()
      }
      const storeA = createTestSyncStore(profileA)
      const storeB = createTestSyncStore(profileB)
      storeA.setSettings({ crossComputerSyncEnabled: true })
      storeB.setSettings({ crossComputerSyncEnabled: true })
      storeA.botList.push(makeTestBot({ id: 'bot-1', name: 'Helper', folderWorkspaceId: 'ws-a' }))
      storeB.botList.push(makeTestBot({ id: 'bot-1', name: 'Helper', folderWorkspaceId: 'ws-b' }))
      seedChat(dbA, {
        sessionId: 'chat-a',
        workspaceId: folderWorkspaceKey('ws-a'),
        title: 'Chat from A',
        messages: ['hello from A', 'hi A']
      })
      seedChat(dbB, {
        sessionId: 'chat-b',
        workspaceId: folderWorkspaceKey('ws-b'),
        title: 'Chat from B',
        messages: ['hello from B']
      })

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
        directory: profileA,
        dbFile: dbA,
        transport: () => null,
        now: clock
      })
      const serviceB = makeService({
        name: 'Computer B',
        store: storeB,
        directory: profileB,
        dbFile: dbB,
        transport: () => transportB,
        now: clock
      })
      const sessionsA = new SessionArchiveStore(join(profileA, 'computer-sync', 'sessions'))
      const sessionsB = new SessionArchiveStore(join(profileB, 'computer-sync', 'sessions'))

      await serviceA.syncNow(true)
      now += 1_000
      await serviceB.syncNow(true)

      expect((await sessionsA.listSummaries()).map((entry) => entry.sessionId).sort()).toEqual([
        'chat-a',
        'chat-b'
      ])
      expect((await sessionsB.listSummaries()).map((entry) => entry.sessionId).sort()).toEqual([
        'chat-a',
        'chat-b'
      ])
      const receivedByA = await sessionsA.readArchive('chat-b')
      expect(receivedByA).toMatchObject({
        title: 'Chat from B',
        botId: 'bot-1',
        botName: 'Helper',
        itemCount: 1,
        sourceDeviceName: 'Computer B'
      })
      expect(receivedByA?.items[0]?.role).toBe('user')
      const receivedByB = await sessionsB.readArchive('chat-a')
      expect(receivedByB?.title).toBe('Chat from A')
      expect(receivedByB?.itemCount).toBe(2)

      // B adds another message to its completed chat; A sees the updated snapshot.
      now += 1_000
      seedChat(dbB, {
        sessionId: 'chat-b',
        workspaceId: folderWorkspaceKey('ws-b'),
        title: 'Chat from B',
        messages: ['hello from B', 'more from B']
      })
      await serviceB.syncNow(true)
      const updatedOnA = await sessionsA.readArchive('chat-b')
      expect(updatedOnA?.itemCount).toBe(2)
      expect(JSON.stringify(updatedOnA?.items)).toContain('more from B')

      // Deleting the source chat on B removes its archive on A.
      now += 1_000
      clearChat(dbB, 'chat-b')
      await serviceB.syncNow(true)
      expect(await sessionsA.readArchive('chat-b')).toBeNull()
      expect((await sessionsA.listSummaries()).map((entry) => entry.sessionId)).toEqual(['chat-a'])
      expect((await sessionsB.listSummaries()).map((entry) => entry.sessionId)).toEqual(['chat-a'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
