import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { migrateBotItems } from '../bots/items/bot-items-schema'
import { createBotItemsSyncAdapter } from './bot-items-sync-adapter'
import { itemSyncKey } from '../../shared/computer-sync/computer-sync-scope'
import { canonicalJson } from './sync-record'
import type { StoredSyncRecord } from './sync-state'

function createItemsDb(file: string): void {
  const db = new SyncDatabase(file)
  db.exec('PRAGMA journal_mode = WAL')
  migrateBotItems(db)
  db.close()
}

function seedItem(
  file: string,
  options: {
    uid: string
    number: number
    status?: string
    title?: string
    withQuestion?: boolean
    withComment?: boolean
  }
): void {
  const db = new SyncDatabase(file, { timeout: 5000 })
  db.exec('BEGIN IMMEDIATE')
  try {
    const now = 1_700_000_000_000
    db.prepare(
      `INSERT INTO items (uid, number, owner_bot_id, chat_id, source, made_by, title, status,
         version, last_event_id, last_activity_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)`
    ).run(
      options.uid,
      options.number,
      'bot-owner',
      'chat-1',
      JSON.stringify({ kind: 'home', title: 'Home Chat' }),
      JSON.stringify({ botId: 'bot-owner', chatId: 'chat-1' }),
      options.title ?? 'Item title',
      options.status ?? 'working',
      now,
      now,
      now
    )
    const insertEvent = db.prepare(
      `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    const made = insertEvent.run(
      options.uid,
      'made',
      JSON.stringify({ kind: 'bot', botId: 'bot-owner', chatId: 'chat-1' }),
      JSON.stringify({ title: options.title ?? 'Item title', status: 'planned' }),
      'sent',
      1,
      now
    )
    let lastEventId = Number(made.lastInsertRowid)
    let questionEvent: number | null = null
    if (options.withQuestion) {
      const question = insertEvent.run(
        options.uid,
        'status',
        JSON.stringify({ kind: 'bot', botId: 'bot-owner', chatId: 'chat-1' }),
        JSON.stringify({ from: 'working', to: 'needs_you' }),
        null,
        0,
        now + 1
      )
      questionEvent = Number(question.lastInsertRowid)
      lastEventId = questionEvent
    }
    if (options.withComment) {
      const comment = insertEvent.run(
        options.uid,
        'commented',
        JSON.stringify({ kind: 'owner', device: 'local' }),
        JSON.stringify({ text: 'please check' }),
        'owed',
        0,
        now + 2
      )
      lastEventId = Number(comment.lastInsertRowid)
    }
    db.prepare(
      `UPDATE items SET last_event_id = ?, question_event = ?, version = 2, last_activity_at = ?
       WHERE uid = ?`
    ).run(lastEventId, questionEvent, now + 2, options.uid)
    db.prepare(`INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, ?, ?, ?)`).run(
      options.uid,
      'url',
      'https://example.test/issue/1',
      lastEventId
    )
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  } finally {
    db.close()
  }
}

function storedRecord(
  payload: unknown,
  overrides: Partial<StoredSyncRecord> = {}
): StoredSyncRecord {
  return {
    key: itemSyncKey('item-1'),
    kind: 'item',
    version: { t: 10, c: 0, d: 'dev-a' },
    hash: 'a'.repeat(64),
    payload,
    changeSeq: 1,
    originDeviceId: 'dev-a',
    localPresent: false,
    pendingApply: true,
    updatedAt: 10,
    ...overrides
  }
}

describe('bot items sync adapter', () => {
  it('round-trips an item with events, links and question references to another database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-items-'))
    try {
      const fileA = join(dir, 'a.sqlite')
      const fileB = join(dir, 'b.sqlite')
      createItemsDb(fileA)
      createItemsDb(fileB)
      seedItem(fileA, {
        uid: 'item-1',
        number: 7,
        status: 'needs_you',
        withQuestion: true,
        withComment: true
      })
      const adapterA = createBotItemsSyncAdapter({ botItemsFile: () => fileA })
      const adapterB = createBotItemsSyncAdapter({ botItemsFile: () => fileB })
      const snapshotA = await adapterA.snapshot()
      expect(snapshotA).toHaveLength(1)
      const payloadA = snapshotA[0]?.payload
      expect(payloadA).toMatchObject({
        uid: 'item-1',
        number: 7,
        ownerBotId: 'bot-owner',
        status: 'needs_you',
        title: 'Item title'
      })

      const applied = await adapterB.apply(storedRecord(payloadA))
      expect(applied).toBe('applied')
      const snapshotB = await adapterB.snapshot()
      expect(snapshotB).toHaveLength(1)
      // Read-back must hash the same as what came from A, or the computers would keep re-sending.
      expect(canonicalJson(snapshotB[0]?.payload)).toBe(canonicalJson(payloadA))

      const dbB = new SyncDatabase(fileB, { readonly: true, fileMustExist: true })
      try {
        const events = dbB
          .prepare(
            'SELECT id, kind, mail, action, actor, data, created_at FROM item_events WHERE item_uid = ? ORDER BY id'
          )
          .all('item-1')
        expect(events).toHaveLength(3)
        for (const event of events) {
          expect(event.mail).toBeNull()
          expect(Number(event.action)).toBe(0)
        }
        const item = dbB
          .prepare('SELECT question_event, last_event_id FROM items WHERE uid = ?')
          .get('item-1')
        expect(item?.question_event).not.toBeNull()
        expect(Number(item?.question_event)).toBe(Number(events[1]?.id ?? events[0]?.id))
        expect(Number(item?.last_event_id)).toBe(Number(events[2]?.id ?? events[0]?.id))
        const links = dbB
          .prepare('SELECT kind, ref FROM item_links WHERE item_uid = ?')
          .all('item-1')
        expect(links).toEqual([{ kind: 'url', ref: 'https://example.test/issue/1' }])
      } finally {
        dbB.close()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('unions local events with incoming ones and remaps a conflicting item number', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-items-'))
    try {
      const fileA = join(dir, 'a.sqlite')
      const fileB = join(dir, 'b.sqlite')
      createItemsDb(fileA)
      createItemsDb(fileB)
      seedItem(fileA, { uid: 'item-1', number: 1, status: 'working' })
      seedItem(fileB, { uid: 'item-local', number: 1, status: 'planned', title: 'Local item' })
      // B comments on the same logical item before A's update arrives.
      const dbBSeed = new SyncDatabase(fileB, { timeout: 5000 })
      dbBSeed
        .prepare(
          `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          'item-1',
          'made',
          JSON.stringify({ kind: 'bot', botId: 'bot-owner', chatId: 'chat-1' }),
          JSON.stringify({ title: 'Item title', status: 'planned' }),
          null,
          0,
          1_700_000_000_000
        )
      dbBSeed
        .prepare(
          `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, ?, ?, ?, NULL, 0, ?)`
        )
        .run(
          'item-1',
          'commented',
          JSON.stringify({ kind: 'bot', botId: 'bot-owner', chatId: 'chat-1' }),
          JSON.stringify({ text: 'local comment' }),
          1_700_000_000_001
        )
      dbBSeed.close()

      const adapterA = createBotItemsSyncAdapter({ botItemsFile: () => fileA })
      const adapterB = createBotItemsSyncAdapter({ botItemsFile: () => fileB })
      const snapshotA = await adapterA.snapshot()
      const result = await adapterB.apply(storedRecord(snapshotA[0]?.payload))
      expect(result).toBe('applied')
      const snapshotB = await adapterB.snapshot()
      const synced = snapshotB.find((record) => record.key === 'item:item-1')
      expect(synced).toBeDefined()
      const payloadB = synced?.payload as { number: number; events: { data: { text?: string } }[] }
      expect(payloadB.number).toBe(2)
      const texts = payloadB.events
        .map((event) => event.data.text)
        .filter((text): text is string => typeof text === 'string')
      expect(texts).toContain('local comment')
      const localItem = snapshotB.find((record) => record.key === 'item:item-local')
      expect(localItem).toBeDefined()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('deletes the item, its events and links on a tombstone, and reports unmapped without a database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-sync-items-'))
    try {
      const fileA = join(dir, 'a.sqlite')
      const fileB = join(dir, 'b.sqlite')
      createItemsDb(fileA)
      createItemsDb(fileB)
      seedItem(fileA, { uid: 'item-1', number: 1 })
      seedItem(fileB, { uid: 'item-1', number: 1 })
      const adapterB = createBotItemsSyncAdapter({ botItemsFile: () => fileB })
      const removed = await adapterB.apply(
        storedRecord(null, { key: itemSyncKey('item-1'), deleted: true, payload: undefined })
      )
      expect(removed).toBe('removed')
      expect(await adapterB.snapshot()).toHaveLength(0)

      const missing = createBotItemsSyncAdapter({ botItemsFile: () => join(dir, 'missing.sqlite') })
      expect(await missing.snapshot()).toEqual([])
      expect(await missing.apply(storedRecord({ uid: 'item-1' }))).toBe('unmapped')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
