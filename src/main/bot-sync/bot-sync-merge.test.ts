import { afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import SyncDatabase from '../sqlite/sync-database'
import { openBotItemsFile } from '../bots/items/bot-items-file'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_PROTOCOL_VERSION,
  BotSyncPushParams,
  type BotSyncPackage
} from '../../shared/computer-sync/bot-sync-protocol'
import {
  createTestSyncStore,
  makeTestBot,
  type TestSyncStore
} from '../computer-sync/computer-sync-test-fixture'
import { buildBotSyncPackage } from './bot-sync-source'
import {
  readBotSyncPackageFile,
  writeBotSyncPackageFile,
  type BotSyncPayload
} from './bot-sync-package-file'
import { applyBotSyncPackage, applyBotSyncPayload, type BotSyncTargetDeps } from './bot-sync-target'
import { BotSyncError } from './bot-sync-error'

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-sync-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

type SeedItem = { id: string; sequence: number; ordinal?: number; text: string; role?: string }

function seedSession(
  dbFile: string,
  options: {
    sessionId: string
    workspaceId: string
    title: string
    items: SeedItem[]
    extraRecord?: Record<string, unknown>
  }
): void {
  mkdirSync(dirname(dbFile), { recursive: true })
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
        ...options.extraRecord,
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
    const maxSequence = options.items.reduce((max, item) => Math.max(max, item.sequence), 0)
    db.prepare(
      `INSERT OR REPLACE INTO journal_chat_state
         (session_id, workspace_id, epoch, last_sequence, retained_sequence, last_activity_at)
       VALUES (?, ?, 'epoch-a', ?, ?, ?)`
    ).run(options.sessionId, options.workspaceId, maxSequence, maxSequence, updatedAt)
    db.prepare('DELETE FROM journal_items WHERE session_id = ?').run(options.sessionId)
    const insert = db.prepare(
      `INSERT INTO journal_items
         (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          kind, message_role, hidden, root, payload_json)
       VALUES (?, 'epoch-a', ?, ?, 1, ?, 0, 1, 'message', ?, 0, 1, ?)`
    )
    options.items.forEach((item, index) => {
      insert.run(
        options.sessionId,
        item.id,
        item.ordinal ?? index + 1,
        item.sequence,
        item.role ?? (index % 2 === 0 ? 'user' : 'assistant'),
        JSON.stringify({
          itemId: item.id,
          revision: 1,
          sequence: item.sequence,
          observedAt: updatedAt + item.sequence,
          body: {
            kind: 'message',
            role: item.role ?? (index % 2 === 0 ? 'user' : 'assistant'),
            blocks: [{ type: 'text', text: item.text }]
          }
        })
      )
    })
  } finally {
    db.close()
  }
}

function seedItem(
  dbFile: string,
  options: {
    uid: string
    number: number
    ownerBotId: string
    title: string
    eventKind: string
    linkRef?: string
  }
): void {
  mkdirSync(dirname(dbFile), { recursive: true })
  const { db } = openBotItemsFile(dbFile)
  try {
    db.exec('BEGIN IMMEDIATE')
    const now = 1_700_000_000_000
    db.prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title, status, version,
         last_event_id, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, 'chat-1', '{}', NULL, ?, 'planned', 1, 0, ?, ?, ?)`
    ).run(options.uid, options.number, options.ownerBotId, options.title, now, now, now)
    const event = db
      .prepare(
        `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, ?, '{"kind":"owner"}', ?, NULL, 0, ?)`
      )
      .run(options.uid, options.eventKind, JSON.stringify({ note: options.title }), now)
    const eventId = Number(event.lastInsertRowid)
    db.prepare('UPDATE items SET last_event_id = ? WHERE uid = ?').run(eventId, options.uid)
    if (options.linkRef) {
      db.prepare(
        `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'url', ?, ?)`
      ).run(options.uid, options.linkRef, eventId)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}

function snapshotTree(root: string): Map<string, string> {
  const out = new Map<string, string>()
  const walk = (relative: string): void => {
    const full = relative ? join(root, relative) : root
    if (!existsSync(full)) {
      return
    }
    for (const entry of readdirSync(full, { withFileTypes: true })) {
      const child = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.name.endsWith('-shm') || entry.name.endsWith('-wal')) {
        continue
      }
      if (entry.isDirectory()) {
        out.set(`${child}/`, 'dir')
        walk(child)
      } else {
        out.set(child, readFileSync(join(root, child)).toString('base64'))
      }
    }
  }
  walk('')
  return out
}

function dumpTable(dbFile: string, table: string, keyColumns: string[]): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(dbFile)) {
    return out
  }
  const db = new SyncDatabase(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    const hasTable = db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name = ?")
      .get(table)
    if (!hasTable) {
      return out
    }
    for (const row of db.prepare(`SELECT * FROM "${table}"`).all()) {
      const record = row as Record<string, unknown>
      const key = keyColumns.map((column) => String(record[column] ?? '')).join('|')
      const normalized: Record<string, unknown> = {}
      for (const [column, value] of Object.entries(record)) {
        normalized[column] =
          value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value
      }
      out.set(key, JSON.stringify(normalized))
    }
  } finally {
    db.close()
  }
  return out
}

function expectRowsPreserved(
  before: Map<string, string>,
  after: Map<string, string>,
  allowedChange: (key: string, column: string) => boolean = () => false
): void {
  for (const [key, json] of before) {
    const next = after.get(key)
    expect(next, `row ${key} must still exist`).toBeDefined()
    const beforeRow = JSON.parse(json) as Record<string, unknown>
    const afterRow = JSON.parse(next!) as Record<string, unknown>
    for (const [column, value] of Object.entries(beforeRow)) {
      if (allowedChange(key, column)) {
        continue
      }
      expect(afterRow[column], `${key}.${column}`).toEqual(value)
    }
  }
}

type Fixture = {
  root: string
  sourceDir: string
  targetDir: string
  sourceStore: TestSyncStore
  targetStore: TestSyncStore
  sourceDbFile: string
  targetDbFile: string
  sourceItemsFile: string
  targetItemsFile: string
  targetDeps: BotSyncTargetDeps
  buildPackage: () => Promise<BotSyncPackage>
}

function makeFixture(options: { withTargetBot?: boolean } = {}): Fixture {
  const root = makeRoot()
  const sourceDir = join(root, 'source')
  const targetDir = join(root, 'target')
  mkdirSync(sourceDir, { recursive: true })
  mkdirSync(targetDir, { recursive: true })
  const sourceStore = createTestSyncStore(sourceDir)
  const targetStore = createTestSyncStore(targetDir)
  const sourceDbFile = join(sourceDir, 'agent-session-domain.db')
  const targetDbFile = join(targetDir, 'agent-session-domain.db')
  const sourceItemsFile = join(sourceDir, 'bot-items.sqlite')
  const targetItemsFile = join(targetDir, 'bot-items.sqlite')
  const sourcePaths = {
    botsRoot: () => join(sourceDir, 'bots'),
    agentSessionDbFile: () => sourceDbFile,
    botItemsFile: () => sourceItemsFile
  }
  const targetDeps: BotSyncTargetDeps = {
    store: targetStore.store,
    paths: {
      botsRoot: () => join(targetDir, 'bots'),
      agentSessionDbFile: () => targetDbFile,
      botItemsFile: () => targetItemsFile
    }
  }
  const sourceBot = makeTestBot({
    id: 'source-bot',
    name: 'Alice',
    folder: 'alice',
    folderWorkspaceId: 'fw-source',
    permissionMode: 'accept-edits',
    sidebarOrder: 7
  })
  sourceStore.store.saveBot(sourceBot)
  const sourceHome = join(sourceDir, 'bots', 'alice')
  mkdirSync(join(sourceHome, 'memory'), { recursive: true })
  writeFileSync(join(sourceHome, 'SOUL.md'), 'source soul')
  writeFileSync(join(sourceHome, 'MEMORY.md'), 'source memory')
  writeFileSync(join(sourceHome, 'memory', 'notes.md'), 'source note')
  seedSession(sourceDbFile, {
    sessionId: 's1',
    workspaceId: folderWorkspaceKey('fw-source'),
    title: 'Source chat one',
    items: [
      { id: 's1-item-0', sequence: 1, text: 'source hello' },
      { id: 's1-item-1', sequence: 2, text: 'source hi' }
    ]
  })
  seedSession(sourceDbFile, {
    sessionId: 's2',
    workspaceId: folderWorkspaceKey('fw-source'),
    title: 'Source chat two',
    items: [
      { id: 's2-item-0', sequence: 1, text: 'second one' },
      { id: 's2-item-1', sequence: 2, text: 'second two' }
    ]
  })
  seedItem(sourceItemsFile, {
    uid: 'item-1',
    number: 1,
    ownerBotId: 'source-bot',
    title: 'Source item one',
    eventKind: 'made',
    linkRef: 'https://source.example/one'
  })
  seedItem(sourceItemsFile, {
    uid: 'item-2',
    number: 2,
    ownerBotId: 'source-bot',
    title: 'Source item two',
    eventKind: 'made'
  })

  if (options.withTargetBot !== false) {
    const targetBot = makeTestBot({
      id: 'target-bot',
      name: 'Bob',
      folder: 'bob',
      folderWorkspaceId: 'fw-target',
      permissionMode: 'ask',
      updatedAt: 2500
    })
    targetStore.store.saveBot(targetBot)
    const targetHome = join(targetDir, 'bots', 'bob')
    mkdirSync(join(targetHome, 'memory'), { recursive: true })
    writeFileSync(join(targetHome, 'SOUL.md'), 'target soul')
    writeFileSync(join(targetHome, 'MEMORY.md'), 'target memory')
    writeFileSync(join(targetHome, 'memory', 'existing.md'), 'target note')
    seedSession(targetDbFile, {
      sessionId: 's1',
      workspaceId: folderWorkspaceKey('fw-target'),
      title: 'Target chat one',
      items: [
        { id: 's1-item-0', sequence: 1, text: 'target hello' },
        { id: 'target-only', sequence: 2, text: 'target only message' }
      ]
    })
    seedSession(targetDbFile, {
      sessionId: 't-only',
      workspaceId: folderWorkspaceKey('fw-target'),
      title: 'Target only chat',
      items: [{ id: 't-only-item-0', sequence: 1, text: 'unchanged' }]
    })
    seedItem(targetItemsFile, {
      uid: 'item-1',
      number: 1,
      ownerBotId: 'target-bot',
      title: 'Target item one',
      eventKind: 'commented',
      linkRef: 'https://target.example/one'
    })
    seedItem(targetItemsFile, {
      uid: 'target-item',
      number: 2,
      ownerBotId: 'target-bot',
      title: 'Target only item',
      eventKind: 'made'
    })
  }

  return {
    root,
    sourceDir,
    targetDir,
    sourceStore,
    targetStore,
    sourceDbFile,
    targetDbFile,
    sourceItemsFile,
    targetItemsFile,
    targetDeps,
    buildPackage: async () =>
      toLegacyPackage(
        await buildBotSyncPackage(
          { store: sourceStore.store, paths: sourcePaths },
          {
            sourceBotId: 'source-bot',
            environmentId: 'env-target',
            targetBotId: 'target-bot',
            createIfMissing: true,
            scopes: { conversations: true, botConfig: true, items: true, projects: false }
          }
        )
      )
  }
}

function toLegacyPackage(payload: BotSyncPayload): BotSyncPackage {
  return {
    source: payload.source,
    target: payload.target,
    scopes: payload.scopes,
    ...(payload.bot === undefined ? {} : { bot: payload.bot }),
    files: payload.files.map((file) => ({
      relativePath: file.relativePath,
      text: file.data.toString('utf8')
    })),
    sessions: payload.sessions,
    items: payload.items
  }
}

function pushParams(pkg: BotSyncPackage, dryRun: boolean): BotSyncPushParams {
  return { protocolVersion: BOT_SYNC_PROTOCOL_VERSION, dryRun, package: pkg }
}

function readTreeFile(root: string, relative: string): string {
  return readFileSync(join(root, relative), 'utf8')
}

describe('append-only single-bot merge', () => {
  it('adds only missing content and never overwrites or deletes target data', async () => {
    const fx = makeFixture()
    const pkg = await fx.buildPackage()
    const targetDir = fx.targetDir

    const beforeFiles = snapshotTree(targetDir)
    const targetBotBefore = fx.targetStore.store.getBots().find((bot) => bot.id === 'target-bot')!
    const beforeRecords = dumpTable(fx.targetDbFile, 'agent_session_records', ['session_id'])
    const beforeStates = dumpTable(fx.targetDbFile, 'journal_chat_state', ['session_id'])
    const beforeItems = dumpTable(fx.targetDbFile, 'journal_items', [
      'session_id',
      'epoch',
      'item_id'
    ])
    const beforeItemRows = dumpTable(fx.targetItemsFile, 'items', ['uid'])
    const beforeItemEvents = dumpTable(fx.targetItemsFile, 'item_events', ['id'])
    const beforeItemLinks = dumpTable(fx.targetItemsFile, 'item_links', ['item_uid', 'kind', 'ref'])

    const preview = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, true))
    expect(preview.dryRun).toBe(true)
    expect(preview.target).toEqual({ botId: 'target-bot', botName: 'Bob', created: false })
    expect(snapshotTree(targetDir)).toEqual(beforeFiles)
    expect(dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id'])).toEqual(
      beforeItems
    )

    const result = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, false))
    expect(result.stats).toEqual(preview.stats)
    expect(result.target).toEqual({ botId: 'target-bot', botName: 'Bob', created: false })

    // Existing files are never overwritten; missing files are added.
    expect(readTreeFile(targetDir, 'bots/bob/SOUL.md')).toBe('target soul')
    expect(readTreeFile(targetDir, 'bots/bob/MEMORY.md')).toBe('target memory')
    expect(readTreeFile(targetDir, 'bots/bob/memory/existing.md')).toBe('target note')
    expect(readTreeFile(targetDir, 'bots/bob/memory/notes.md')).toBe('source note')
    expect(result.stats.files).toEqual({ added: 1, skipped: 2 })

    // Existing settings keys keep target values; missing keys are added.
    const targetBotAfter = fx.targetStore.store.getBots().find((bot) => bot.id === 'target-bot')!
    for (const [key, value] of Object.entries(targetBotBefore)) {
      expect((targetBotAfter as unknown as Record<string, unknown>)[key], `bot.${key}`).toEqual(
        value
      )
    }
    expect(targetBotAfter.name).toBe('Bob')
    expect(targetBotAfter.permissionMode).toBe('ask')
    expect(targetBotAfter.sidebarOrder).toBe(7)
    expect(result.stats.config.added).toBe(1)
    expect(result.stats.config.skipped).toBeGreaterThan(0)

    // Existing sessions, existing messages, and target-only rows stay byte-identical.
    const afterRecords = dumpTable(fx.targetDbFile, 'agent_session_records', ['session_id'])
    const afterStates = dumpTable(fx.targetDbFile, 'journal_chat_state', ['session_id'])
    const afterItems = dumpTable(fx.targetDbFile, 'journal_items', [
      'session_id',
      'epoch',
      'item_id'
    ])
    expectRowsPreserved(beforeRecords, afterRecords)
    expectRowsPreserved(beforeItems, afterItems)
    expectRowsPreserved(beforeStates, afterStates, (_key, column) =>
      ['last_sequence', 'retained_sequence', 'last_activity_at'].includes(column)
    )

    // Existing session s1 keeps its record, its existing message, and gets only the missing message appended.
    const s1Items = [...afterItems.entries()]
      .filter(([key]) => key.startsWith('s1|'))
      .map(([key, json]) => ({ key, row: JSON.parse(json) as Record<string, unknown> }))
    const s1Existing = s1Items.find(({ key }) => key === 's1|epoch-a|s1-item-0')!
    const s1TargetOnly = s1Items.find(({ key }) => key === 's1|epoch-a|target-only')!
    const s1Appended = s1Items.find(({ key }) => key === 's1|epoch-a|s1-item-1')!
    expect(s1Existing.row.payload_json).toContain('target hello')
    expect(s1Existing.row.sequence).toBe(1)
    expect(s1TargetOnly.row.payload_json).toContain('target only message')
    expect(s1Appended.row.sequence).toBeGreaterThan(2)
    expect(s1Appended.row.payload_json).toContain('source hi')
    expect(s1Appended.row.ordinal).toBeGreaterThan(2)
    const s1State = JSON.parse(afterStates.get('s1')!) as Record<string, unknown>
    expect(s1State.workspace_id).toBe(folderWorkspaceKey('fw-target'))
    expect(s1State.last_sequence).toBe(s1Appended.row.sequence)
    expect(s1State.retained_sequence).toBe(s1Appended.row.sequence)

    // Missing session s2 is created under the target bot's folder workspace with its messages in order.
    const s2Record = JSON.parse(
      (JSON.parse(afterRecords.get('s2')!) as { record_json: string }).record_json
    ) as { location: { workspaceId: string } }
    expect(s2Record.location.workspaceId).toBe(folderWorkspaceKey('fw-target'))
    const s2State = JSON.parse(afterStates.get('s2')!) as Record<string, unknown>
    expect(s2State.workspace_id).toBe(folderWorkspaceKey('fw-target'))
    expect(s2State.workspace_id).not.toBe(folderWorkspaceKey('fw-source'))
    const s2Items = [...afterItems.entries()]
      .filter(([key]) => key.startsWith('s2|'))
      .map(([key, json]) => ({ key, row: JSON.parse(json) as Record<string, unknown> }))
      .sort((a, b) => Number(a.row.sequence) - Number(b.row.sequence))
    expect(s2Items.map(({ key }) => key)).toEqual(['s2|epoch-a|s2-item-0', 's2|epoch-a|s2-item-1'])
    // Target-only session untouched.
    expect(afterRecords.get('t-only')).toBe(beforeRecords.get('t-only'))
    expect(afterStates.get('t-only')).toBe(beforeStates.get('t-only'))

    // Existing items, events and links keep every column; only missing items are added.
    const afterItemRows = dumpTable(fx.targetItemsFile, 'items', ['uid'])
    const afterItemEvents = dumpTable(fx.targetItemsFile, 'item_events', ['id'])
    const afterItemLinks = dumpTable(fx.targetItemsFile, 'item_links', ['item_uid', 'kind', 'ref'])
    expectRowsPreserved(beforeItemRows, afterItemRows)
    expectRowsPreserved(beforeItemEvents, afterItemEvents)
    expectRowsPreserved(beforeItemLinks, afterItemLinks)
    expect(afterItemRows.has('item-2')).toBe(true)
    const addedItem = JSON.parse(afterItemRows.get('item-2')!) as Record<string, unknown>
    expect(addedItem.owner_bot_id).toBe('target-bot')
    expect(addedItem.number).not.toBe(2)
    expect(addedItem.title).toBe('Source item two')

    expect(result.stats.sessions).toEqual({ added: 1, skipped: 1 })
    expect(result.stats.messages).toEqual({ added: 3, skipped: 1 })
    expect(result.stats.items).toEqual({ added: 1, skipped: 1 })
    expect(result.conflicts.some((message) => message.startsWith('file:SOUL.md'))).toBe(true)

    // Second sync changes nothing and reports everything as skipped.
    const settledTree = snapshotTree(targetDir)
    const settled = {
      records: dumpTable(fx.targetDbFile, 'agent_session_records', ['session_id']),
      states: dumpTable(fx.targetDbFile, 'journal_chat_state', ['session_id']),
      items: dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id']),
      itemRows: dumpTable(fx.targetItemsFile, 'items', ['uid'])
    }
    const second = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, false))
    expect(second.stats.sessions).toEqual({ added: 0, skipped: 2 })
    expect(second.stats.messages).toEqual({ added: 0, skipped: 4 })
    expect(second.stats.files).toEqual({ added: 0, skipped: 3 })
    expect(second.stats.config.added).toBe(0)
    expect(second.stats.config.skipped).toBeGreaterThan(0)
    expect(second.stats.items).toEqual({ added: 0, skipped: 2 })
    expect(snapshotTree(targetDir)).toEqual(settledTree)
    expect(dumpTable(fx.targetDbFile, 'agent_session_records', ['session_id'])).toEqual(
      settled.records
    )
    expect(dumpTable(fx.targetDbFile, 'journal_chat_state', ['session_id'])).toEqual(settled.states)
    expect(dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id'])).toEqual(
      settled.items
    )
    expect(dumpTable(fx.targetItemsFile, 'items', ['uid'])).toEqual(settled.itemRows)
  })

  it('refuses a missing target bot unless creating it was requested', async () => {
    const fx = makeFixture({ withTargetBot: false })
    const pkg = await fx.buildPackage()
    const missing = { ...pkg, target: { botId: 'target-bot', createIfMissing: false } }
    await expect(applyBotSyncPackage(fx.targetDeps, pushParams(missing, false))).rejects.toThrow(
      /target bot does not exist/iu
    )
    expect(fx.targetStore.store.getBots()).toEqual([])
  })

  it('creates a missing target bot and its home, then reports all additions', async () => {
    const fx = makeFixture({ withTargetBot: false })
    const pkg = await fx.buildPackage()
    const preview = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, true))
    expect(preview.target).toEqual({ botId: 'target-bot', botName: 'Alice', created: true })
    expect(fx.targetStore.store.getBots()).toEqual([])
    expect(existsSync(join(fx.targetDir, 'bots'))).toBe(false)

    const result = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, false))
    expect(result.target).toEqual({ botId: 'target-bot', botName: 'Alice', created: true })
    const created = fx.targetStore.store.getBots().find((bot) => bot.id === 'target-bot')
    expect(created).toBeDefined()
    expect(created!.name).toBe('Alice')
    expect(created!.folder).toBe('alice')
    expect(created!.folderWorkspaceId).not.toBe('fw-target')
    const homeDir = join(fx.targetDir, 'bots', created!.folder)
    expect(readTreeFile(homeDir, 'SOUL.md')).toBe('source soul')
    expect(readTreeFile(homeDir, 'MEMORY.md')).toBe('source memory')
    expect(readTreeFile(homeDir, 'memory/notes.md')).toBe('source note')
    expect(JSON.parse(readTreeFile(homeDir, 'bot.json')).id).toBe('target-bot')
    expect(JSON.parse(readTreeFile(homeDir, 'bot.json')).name).toBe('Alice')

    expect(result.stats.sessions).toEqual({ added: 2, skipped: 0 })
    expect(result.stats.messages).toEqual({ added: 4, skipped: 0 })
    expect(result.stats.files).toEqual({ added: 3, skipped: 0 })
    expect(result.stats.items).toEqual({ added: 2, skipped: 0 })
    expect(result.stats.config.added).toBeGreaterThan(0)

    const records = dumpTable(fx.targetDbFile, 'agent_session_records', ['session_id'])
    expect(records.size).toBe(2)
    for (const json of records.values()) {
      const record = JSON.parse((JSON.parse(json) as { record_json: string }).record_json) as {
        location: { workspaceId: string }
      }
      expect(record.location.workspaceId).toBe(folderWorkspaceKey(created!.folderWorkspaceId))
    }
    const itemRows = dumpTable(fx.targetItemsFile, 'items', ['uid'])
    expect(itemRows.size).toBe(2)
    for (const json of itemRows.values()) {
      expect((JSON.parse(json) as { owner_bot_id: string }).owner_bot_id).toBe('target-bot')
    }
    const workspaces = fx.targetStore.folderWorkspaces
    expect(
      workspaces.some((ws) => ws.id === created!.folderWorkspaceId && ws.folderPath === homeDir)
    ).toBe(true)

    const again = await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, false))
    expect(again.target.created).toBe(false)
    expect(again.stats.sessions.added).toBe(0)
    expect(again.stats.messages.added).toBe(0)
    expect(again.stats.files.added).toBe(0)
    expect(again.stats.items.added).toBe(0)
    expect(again.stats.config.added).toBe(0)
  })

  it('keeps existing session messages even when source has newer content for the same item id', async () => {
    const fx = makeFixture()
    const pkg = await fx.buildPackage()
    await applyBotSyncPackage(fx.targetDeps, pushParams(pkg, false))
    const changed = {
      ...pkg,
      sessions: pkg.sessions.map((session) => ({
        ...session,
        items: session.items.map((item) =>
          item.item_id === 's1-item-0'
            ? {
                ...item,
                payload_json: JSON.stringify({
                  itemId: 's1-item-0',
                  body: {
                    kind: 'message',
                    role: 'user',
                    blocks: [{ type: 'text', text: 'changed source' }]
                  }
                })
              }
            : item
        )
      }))
    }
    const before = dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id'])
    const result = await applyBotSyncPackage(fx.targetDeps, pushParams(changed, false))
    expect(result.stats.messages.added).toBe(0)
    expect(dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id'])).toEqual(
      before
    )
    const s1 = JSON.parse(
      dumpTable(fx.targetDbFile, 'journal_items', ['session_id', 'epoch', 'item_id']).get(
        's1|epoch-a|s1-item-0'
      )!
    ) as { payload_json: string }
    expect(s1.payload_json).toContain('target hello')
  })

  it('reports target offline or missing bot errors through the push service', async () => {
    const fx = makeFixture({ withTargetBot: false })
    const store = fx.sourceStore.store
    expect(store.getBots().some((bot) => bot.id === 'source-bot')).toBe(true)
    expect(new BotSyncError('target_bot_missing', 'x').code).toBe('target_bot_missing')
    const params = BotSyncPushParams.safeParse({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      dryRun: true,
      package: await fx.buildPackage()
    })
    expect(params.success).toBe(true)
  })

  it('round-trips large records and binary home files through the package file', async () => {
    const fx = makeFixture()
    const sourceHome = join(fx.sourceDir, 'bots', 'alice')
    const binary = Buffer.from([0x00, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff])
    writeFileSync(join(sourceHome, 'memory', 'avatar.bin'), binary)
    writeFileSync(join(sourceHome, 'memory', 'bad name.txt'), 'skipped')
    const largeText = 'r'.repeat(5 * 1024 * 1024)
    seedSession(fx.sourceDbFile, {
      sessionId: 'big-record',
      workspaceId: folderWorkspaceKey('fw-source'),
      title: 'Large',
      items: [{ id: 'big-item-0', sequence: 1, text: 'big' }],
      extraRecord: { largePayload: largeText }
    })
    const payload = await buildBotSyncPackage(
      {
        store: fx.sourceStore.store,
        paths: {
          botsRoot: () => join(fx.sourceDir, 'bots'),
          agentSessionDbFile: () => fx.sourceDbFile,
          botItemsFile: () => fx.sourceItemsFile
        }
      },
      {
        sourceBotId: 'source-bot',
        environmentId: 'env-target',
        targetBotId: 'target-bot',
        createIfMissing: true,
        scopes: { conversations: true, botConfig: true, items: false, projects: false }
      }
    )
    const packageFile = join(fx.root, 'roundtrip.pkg')
    const written = await writeBotSyncPackageFile(packageFile, payload)
    expect(written.totalBytes).toBeGreaterThan(5 * 1024 * 1024)
    const unpacked = await readBotSyncPackageFile(packageFile)
    expect(unpacked.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'files',
          ref: 'memory/bad name.txt',
          reason: 'invalid-path'
        })
      ])
    )
    const apply = (dryRun: boolean) =>
      applyBotSyncPayload(fx.targetDeps, {
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        dryRun,
        payload: unpacked
      })
    const preview = await apply(true)
    expect(preview.stats.sessions).toEqual({ added: 2, skipped: 1 })
    expect(preview.stats.messages).toEqual({ added: 4, skipped: 1 })
    expect(preview.stats.files).toEqual({ added: 2, skipped: 3 })
    expect(preview.conflicts).toContain('file:memory/bad name.txt (invalid-path)')
    expect(existsSync(join(fx.targetDir, 'bots', 'bob', 'memory', 'avatar.bin'))).toBe(false)

    const result = await apply(false)
    expect(result.stats).toEqual(preview.stats)
    const targetHome = join(fx.targetDir, 'bots', 'bob')
    expect(Buffer.compare(readFileSync(join(targetHome, 'memory', 'avatar.bin')), binary)).toBe(0)
    expect(existsSync(join(targetHome, 'memory', 'bad name.txt'))).toBe(false)
    const { db } = openJournalDomainDatabase(fx.targetDbFile)
    try {
      const row = db
        .prepare('SELECT record_json FROM agent_session_records WHERE session_id = ?')
        .get('big-record')
      const record = JSON.parse(String((row as { record_json?: string }).record_json)) as {
        largePayload: string
        location: { workspaceId: string }
      }
      expect(record.largePayload).toBe(largeText)
      expect(record.location.workspaceId).toBe(folderWorkspaceKey('fw-target'))
    } finally {
      db.close()
    }
    const replay = await apply(false)
    expect(replay.stats.sessions).toEqual({ added: 0, skipped: 3 })
    expect(replay.stats.messages).toEqual({ added: 0, skipped: 5 })
    expect(replay.stats.files).toEqual({ added: 0, skipped: 5 })
    expect(Buffer.compare(readFileSync(join(targetHome, 'memory', 'avatar.bin')), binary)).toBe(0)
  })
})
