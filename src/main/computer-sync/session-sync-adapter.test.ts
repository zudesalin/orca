import { describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { COMPUTER_SYNC_MAX_RECORD_BYTES } from '../../shared/computer-sync/computer-sync-protocol'
import {
  parseSessionPartPayload,
  type SessionArchiveItem,
  type SessionPartPayload
} from '../../shared/computer-sync/computer-sync-session'
import { canonicalJson } from './sync-record'
import { SessionArchiveStore } from './session-archive-store'
import { createSessionSyncAdapter } from './session-sync-adapter'
import { createTestSyncStore, makeTestBot } from './computer-sync-test-fixture'

function seedSessionDb(file: string): void {
  openJournalDomainDatabase(file).db.close()
}

function recordJson(options: {
  sessionId: string
  workspaceId: string
  claimStatus: 'released' | 'live' | 'reserved'
  updatedAt: number
  name?: string
}): string {
  return JSON.stringify({
    schemaVersion: 2,
    sessionId: options.sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: options.workspaceId,
      workspaceKind: 'folder'
    },
    provider: 'grok',
    accountHome: { variable: 'GROK_HOME', path: '/home/remote/.grok' },
    createdAt: options.updatedAt - 1000,
    updatedAt: options.updatedAt,
    lease: {
      sessionId: options.sessionId,
      runtimeKind: 'native',
      runtimeFence: 3,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'key',
      claimStatus: options.claimStatus,
      unreconciled: false,
      deathEvidence: null
    },
    ...(options.name ? { conversationName: options.name } : {})
  })
}

function insertSession(
  dbFile: string,
  options: {
    sessionId: string
    workspaceId: string
    claimStatus: 'released' | 'live' | 'reserved'
    updatedAt?: number
    name?: string
    lastSequence?: number
    messages?: { role: 'user' | 'assistant'; text: string }[]
  }
): void {
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    const updatedAt = options.updatedAt ?? 1_700_000_000_000
    db.prepare(
      'INSERT OR REPLACE INTO agent_session_records (session_id, record_json) VALUES (?, ?)'
    ).run(
      options.sessionId,
      recordJson({
        sessionId: options.sessionId,
        workspaceId: options.workspaceId,
        claimStatus: options.claimStatus,
        updatedAt,
        ...(options.name ? { name: options.name } : {})
      })
    )
    db.prepare(
      `INSERT OR REPLACE INTO journal_chat_state
         (session_id, workspace_id, epoch, last_sequence, last_activity_at)
       VALUES (?, ?, ?, ?, ?)`
    ).run(options.sessionId, options.workspaceId, 'epoch-1', options.lastSequence ?? 10, updatedAt)
    const messages = options.messages ?? []
    db.prepare('DELETE FROM journal_items WHERE session_id = ?').run(options.sessionId)
    const insertItem = db.prepare(
      `INSERT INTO journal_items
         (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          kind, message_role, hidden, root, payload_json)
       VALUES (?, ?, ?, ?, 1, ?, 0, 1, 'message', ?, 0, 1, ?)`
    )
    messages.forEach((message, index) => {
      const itemId = `${options.sessionId}-item-${index}`
      insertItem.run(
        options.sessionId,
        'epoch-1',
        itemId,
        index + 1,
        index + 1,
        message.role,
        JSON.stringify({
          itemId,
          revision: 1,
          sequence: index + 1,
          observedAt: updatedAt + index,
          body: {
            kind: 'message',
            role: message.role,
            blocks: [{ type: 'text', text: message.text }]
          }
        })
      )
    })
  } finally {
    db.close()
  }
}

function recordFor(payload: SessionPartPayload) {
  const key = `session:${payload.sessionId}:part:${payload.partIndex}`
  return {
    key,
    kind: 'session' as const,
    version: { t: 10, c: 0, d: 'dev-a' },
    hash: 'a'.repeat(64),
    payload,
    changeSeq: 1,
    originDeviceId: 'dev-a',
    localPresent: false,
    pendingApply: true,
    updatedAt: 10
  }
}

function textOf(item: SessionArchiveItem): string {
  const body = item.body as { blocks?: { type: string; text?: string }[] }
  return body.blocks?.map((block) => block.text ?? '').join('') ?? ''
}

describe('session sync adapter', () => {
  it('archives completed bot chats in bounded parts and lets another computer read them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-session-'))
    try {
      const dbA = join(dir, 'agent-session-a.db')
      seedSessionDb(dbA)
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const bot = makeTestBot({ id: 'bot-1', name: 'Orca', folderWorkspaceId: 'ws-1' })
      storeA.botList.push(bot)
      const workspace = folderWorkspaceKey('ws-1')
      const longMessages = Array.from({ length: 24 }, (_, index) => ({
        role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
        text: `message-${index} ${'x'.repeat(10_000)}`
      }))
      insertSession(dbA, {
        sessionId: 'chat-complete',
        workspaceId: workspace,
        claimStatus: 'released',
        name: 'Home',
        messages: longMessages
      })
      insertSession(dbA, {
        sessionId: 'chat-active',
        workspaceId: workspace,
        claimStatus: 'live',
        messages: [{ role: 'user', text: 'still running' }]
      })
      insertSession(dbA, {
        sessionId: 'chat-other-workspace',
        workspaceId: 'folder:someone-else',
        claimStatus: 'released',
        messages: [{ role: 'user', text: 'not a bot chat' }]
      })
      insertSession(dbA, {
        sessionId: 'chat-look-around',
        workspaceId: workspace,
        claimStatus: 'released',
        name: 'Look around',
        messages: [{ role: 'user', text: 'background maintenance' }]
      })
      writeFileSync(
        join(dirname(dbA), 'bot-look-around.json'),
        JSON.stringify({
          bots: {
            'bot-1': {
              runs: [{ sessionId: 'chat-look-around', startedAt: 1, endedAt: 2 }],
              suggestions: []
            }
          }
        })
      )
      const sessionRootA = join(dir, 'profile-a', 'computer-sync', 'sessions')
      const sessionRootB = join(dir, 'profile-b', 'computer-sync', 'sessions')
      const adapterA = createSessionSyncAdapter({
        store: storeA.store,
        agentSessionDbFile: () => dbA,
        sessionStore: new SessionArchiveStore(sessionRootA),
        deviceName: () => 'Computer A',
        now: () => 1_700_000_100_000
      })
      const adapterB = createSessionSyncAdapter({
        store: storeB.store,
        agentSessionDbFile: () => join(dir, 'missing-session.db'),
        sessionStore: new SessionArchiveStore(sessionRootB),
        deviceName: () => 'Computer B'
      })

      const snapshotA = await adapterA.snapshot()
      expect(snapshotA.length).toBeGreaterThan(1)
      expect(snapshotA.every((entry) => entry.key.startsWith('session:chat-complete:part:'))).toBe(
        true
      )
      const payloads = snapshotA.map((entry) => parseSessionPartPayload(entry.payload))
      expect(payloads.every((payload) => payload !== null)).toBe(true)
      const first = payloads[0]!
      expect(first.totalParts).toBe(snapshotA.length)
      expect(first.itemCount).toBe(24)
      expect(first.title).toBe('Home')
      expect(first.botId).toBe('bot-1')
      expect(first.sourceDeviceName).toBe('Computer A')
      for (const entry of snapshotA) {
        expect(Buffer.byteLength(canonicalJson(entry.payload), 'utf8')).toBeLessThan(
          COMPUTER_SYNC_MAX_RECORD_BYTES
        )
      }

      // Parts apply independently and out of order; incomplete archives stay hidden.
      for (const entry of snapshotA.toReversed()) {
        expect(await adapterB.apply(recordFor(entry.payload as SessionPartPayload))).toBe('applied')
      }
      const storeBNative = new SessionArchiveStore(sessionRootB)
      expect(await storeBNative.listSummaries()).toMatchObject([
        {
          sessionId: 'chat-complete',
          itemCount: 24,
          title: 'Home',
          botName: 'Orca',
          totalParts: snapshotA.length
        }
      ])
      const archive = await storeBNative.readArchive('chat-complete')
      expect(archive?.items).toHaveLength(24)
      expect(
        archive?.items.every((item) => item.role === 'user' || item.role === 'assistant')
      ).toBe(true)
      expect(textOf(archive!.items[0]!)).toContain('message-0 ')
      const lastIndex = (payloads[0]!.totalParts ?? 0) - 1
      await storeBNative.deletePart('chat-complete', lastIndex)
      expect(await storeBNative.listSummaries()).toEqual([])
      expect(await storeBNative.readArchive('chat-complete')).toBeNull()
      await storeBNative.writePart(
        'chat-complete',
        lastIndex,
        payloads.find((p) => p!.partIndex === lastIndex)!
      )

      // A later snapshot replaces the archive; old extra parts are removed by the origin.
      insertSession(dbA, {
        sessionId: 'chat-complete',
        workspaceId: workspace,
        claimStatus: 'released',
        updatedAt: 1_700_000_200_000,
        lastSequence: 20,
        name: 'Home updated',
        messages: [{ role: 'user', text: 'short rewrite' }]
      })
      const updated = await adapterA.snapshot()
      expect(updated).toHaveLength(1)
      const updatedPayload = parseSessionPartPayload(updated[0]!.payload)!
      expect(updatedPayload.title).toBe('Home updated')
      expect(updatedPayload.totalParts).toBe(1)
      expect(updatedPayload.snapshotHash).not.toBe(payloads[0]!.snapshotHash)
      expect(await adapterB.apply(recordFor(updatedPayload))).toBe('applied')
      for (let index = 1; index < payloads[0]!.totalParts; index += 1) {
        expect(
          await adapterB.apply({
            ...recordFor(payloads[0]!),
            key: `session:chat-complete:part:${index}`,
            deleted: true,
            payload: undefined
          })
        ).toBe('removed')
      }
      expect((await storeBNative.readArchive('chat-complete'))?.title).toBe('Home updated')
      expect((await storeBNative.readArchive('chat-complete'))?.items).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('freezes an active session at its last completed snapshot and deletes the archive with its source record', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-session-'))
    try {
      const dbFile = join(dir, 'agent-session.db')
      seedSessionDb(dbFile)
      const testStore = createTestSyncStore(join(dir, 'profile'))
      testStore.botList.push(makeTestBot({ id: 'bot-1', folderWorkspaceId: 'ws-1' }))
      const sessionRoot = join(dir, 'profile', 'computer-sync', 'sessions')
      const sessionStore = new SessionArchiveStore(sessionRoot)
      const adapter = createSessionSyncAdapter({
        store: testStore.store,
        agentSessionDbFile: () => dbFile,
        sessionStore,
        deviceName: () => 'Computer A'
      })
      const workspace = folderWorkspaceKey('ws-1')
      insertSession(dbFile, {
        sessionId: 'chat-1',
        workspaceId: workspace,
        claimStatus: 'released',
        messages: [{ role: 'user', text: 'first' }]
      })
      const before = await adapter.snapshot()
      expect(before).toHaveLength(1)
      const beforeHash = parseSessionPartPayload(before[0]!.payload)!.snapshotHash

      // Session becomes active again and receives another message: the completed snapshot stays frozen.
      insertSession(dbFile, {
        sessionId: 'chat-1',
        workspaceId: workspace,
        claimStatus: 'live',
        updatedAt: 1_700_000_500_000,
        lastSequence: 30,
        messages: [{ role: 'user', text: 'while running' }]
      })
      const frozen = await adapter.snapshot()
      expect(frozen).toHaveLength(1)
      expect(parseSessionPartPayload(frozen[0]!.payload)!.snapshotHash).toBe(beforeHash)
      expect((await sessionStore.readArchive('chat-1'))?.items).toHaveLength(1)

      // When it finishes again, the snapshot catches up.
      insertSession(dbFile, {
        sessionId: 'chat-1',
        workspaceId: workspace,
        claimStatus: 'released',
        updatedAt: 1_700_000_600_000,
        lastSequence: 40,
        messages: [
          { role: 'user', text: 'first' },
          { role: 'assistant', text: 'finished reply' }
        ]
      })
      const after = await adapter.snapshot()
      expect(after).toHaveLength(1)
      expect(parseSessionPartPayload(after[0]!.payload)!.snapshotHash).not.toBe(beforeHash)
      expect(await sessionStore.readArchive('chat-1')).toMatchObject({ itemCount: 2 })

      // Dropping the source record propagates deletion as tombstones on the next round.
      const { db } = openJournalDomainDatabase(dbFile)
      db.prepare('DELETE FROM agent_session_records WHERE session_id = ?').run('chat-1')
      db.close()
      expect(await adapter.snapshot()).toEqual([])
      expect(await sessionStore.readArchive('chat-1')).toBeNull()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('truncates oversized item bodies and ignores corrupt archive files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-session-'))
    try {
      const dbFile = join(dir, 'agent-session.db')
      seedSessionDb(dbFile)
      const testStore = createTestSyncStore(join(dir, 'profile'))
      testStore.botList.push(makeTestBot({ id: 'bot-1', folderWorkspaceId: 'ws-1' }))
      const sessionRoot = join(dir, 'profile', 'computer-sync', 'sessions')
      const sessionStore = new SessionArchiveStore(sessionRoot)
      const adapter = createSessionSyncAdapter({
        store: testStore.store,
        agentSessionDbFile: () => dbFile,
        sessionStore,
        deviceName: () => 'Computer A'
      })
      insertSession(dbFile, {
        sessionId: 'chat-big',
        workspaceId: folderWorkspaceKey('ws-1'),
        claimStatus: 'released',
        messages: [{ role: 'user', text: 'y'.repeat(200_000) }]
      })
      const snapshot = await adapter.snapshot()
      expect(snapshot).toHaveLength(1)
      const payload = parseSessionPartPayload(snapshot[0]!.payload)!
      expect(payload.items[0]?.truncated).toBe(true)
      expect(JSON.stringify(payload.items[0]?.body)).toContain('truncated')
      expect(Buffer.byteLength(canonicalJson(snapshot[0]!.payload), 'utf8')).toBeLessThan(
        COMPUTER_SYNC_MAX_RECORD_BYTES
      )

      const corruptDir = join(sessionRoot, 'chat-corrupt')
      mkdirSync(corruptDir, { recursive: true })
      writeFileSync(join(corruptDir, 'part-0.json'), '{"formatVersion":1')
      writeFileSync(join(corruptDir, 'notes.txt'), 'ignore me')
      expect((await sessionStore.listSummaries()).map((entry) => entry.sessionId)).toEqual([
        'chat-big'
      ])
      expect(await sessionStore.readArchive('chat-corrupt')).toBeNull()
      // A valid file in the corrupt directory does not make an invalid part appear.
      expect(readFileSync(join(corruptDir, 'part-0.json'), 'utf8')).toBe('{"formatVersion":1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
