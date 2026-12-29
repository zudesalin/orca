import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { openBotItemsFile } from '../bots/items/bot-items-file'
import {
  actorKindOf,
  eventFingerprint,
  numberOf,
  parseItemPayload,
  parseJsonColumn,
  textOf,
  type SyncedItemPayload
} from '../computer-sync/bot-items-sync-payload'
import { addConflict, type Stats } from './bot-sync-target-shared'

type ItemsMergeInput = { targetBotId: string; items: readonly unknown[]; dryRun: boolean }

function insertSyncedItem(
  db: SyncDatabase,
  payload: SyncedItemPayload,
  ownerBotId: string
): boolean {
  const uid = payload.uid
  const existing = db.prepare('SELECT 1 AS found FROM items WHERE uid = ?').get(uid)
  if (existing) {
    return false
  }
  let number = payload.number
  const holder = db.prepare('SELECT uid FROM items WHERE number = ?').get(payload.number)
  if (holder && textOf(holder.uid) !== uid) {
    const newest = db.prepare('SELECT COALESCE(MAX(number), 0) AS newest FROM items').get()
    number = numberOf(newest?.newest) + 1
  }
  const insertEvent = db.prepare(
    `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
     VALUES (?, ?, ?, ?, NULL, 0, ?)`
  )
  const known = new Set<string>()
  for (const event of payload.events) {
    const actual = eventFingerprint(event)
    if (actual !== event.fingerprint || known.has(actual)) {
      continue
    }
    insertEvent.run(
      uid,
      event.kind,
      JSON.stringify(event.actor ?? null),
      JSON.stringify(event.data ?? {}),
      event.createdAt
    )
    known.add(actual)
  }
  const fingerprintToId = new Map<string, number>()
  let lastEventId = 0
  let othersLastEventId = 0
  let latestEventAt = 0
  for (const row of db
    .prepare(
      'SELECT id, kind, actor, data, created_at FROM item_events WHERE item_uid = ? ORDER BY id'
    )
    .all(uid)) {
    const id = numberOf(row.id)
    const actor = parseJsonColumn(row.actor)
    const createdAt = numberOf(row.created_at)
    const fingerprint = eventFingerprint({
      kind: textOf(row.kind),
      actor,
      data: parseJsonColumn(row.data) ?? {},
      createdAt
    })
    fingerprintToId.set(fingerprint, id)
    lastEventId = Math.max(lastEventId, id)
    latestEventAt = Math.max(latestEventAt, createdAt)
    if (actorKindOf(actor) !== 'owner') {
      othersLastEventId = Math.max(othersLastEventId, id)
    }
  }
  const resolveEvent = (fingerprint: string | null): number | null =>
    fingerprint ? (fingerprintToId.get(fingerprint) ?? null) : null
  const createdAt = payload.createdAt
  const updatedAt = Math.max(payload.updatedAt, createdAt)
  const lastActivityAt = Math.max(payload.lastActivityAt, latestEventAt, createdAt)
  const sourceJson = JSON.stringify(payload.source ?? null)
  const madeByJson = JSON.stringify(payload.madeBy ?? null)
  const actsForJson =
    payload.actsForAccounts === null || payload.actsForAccounts === undefined
      ? null
      : JSON.stringify(payload.actsForAccounts)
  const result = db
    .prepare(
      `INSERT INTO items (number, owner_bot_id, chat_id, source, made_by, title, description, done_means,
         status, question_event, wait_event, close_note, snoozed_until, version, last_event_id,
         last_activity_at, updated_at, closed_at, others_last_event_id, assignee_kind, reassign_event,
         acts_for_accounts, uid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      number,
      ownerBotId,
      payload.chatId,
      sourceJson,
      madeByJson,
      payload.title,
      payload.description,
      payload.doneMeans,
      payload.status,
      resolveEvent(payload.questionEventFingerprint),
      resolveEvent(payload.waitEventFingerprint),
      payload.closeNote,
      payload.snoozedUntil,
      1,
      lastEventId,
      lastActivityAt,
      updatedAt,
      payload.closedAt,
      othersLastEventId,
      payload.assigneeKind,
      resolveEvent(payload.reassignEventFingerprint),
      actsForJson,
      uid,
      createdAt
    )
  if (Number(result.changes ?? 0) <= 0) {
    return false
  }
  const insertLink = db.prepare(
    `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, ?, ?, ?)
     ON CONFLICT (item_uid, kind, ref) DO NOTHING`
  )
  for (const link of payload.links) {
    insertLink.run(uid, link.kind, link.ref, lastEventId)
  }
  return true
}

function existingItemUids(dbFile: string): Set<string> {
  const existingUids = new Set<string>()
  if (!existsSync(dbFile)) {
    return existingUids
  }
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
    const table = db
      .prepare("SELECT 1 AS found FROM sqlite_master WHERE type='table' AND name='items'")
      .get()
    if (table) {
      for (const row of db.prepare('SELECT uid FROM items').all()) {
        existingUids.add(textOf(row.uid))
      }
    }
  } catch {
    // An unreadable items file is treated as empty for the preview; the push will report the real error.
  } finally {
    try {
      db?.close()
    } catch {
      // Ignore close errors.
    }
  }
  return existingUids
}

export function mergeItems(
  dbFile: string,
  input: ItemsMergeInput,
  stats: Stats,
  conflicts: string[]
): void {
  if (input.items.length === 0) {
    return
  }
  const parsed: SyncedItemPayload[] = []
  for (const raw of input.items) {
    const payload = parseItemPayload(raw)
    if (!payload) {
      stats.items.skipped += 1
      addConflict(conflicts, 'item:invalid (skipped)')
      continue
    }
    parsed.push(payload)
  }
  if (parsed.length === 0) {
    return
  }
  if (input.dryRun) {
    const existingUids = existingItemUids(dbFile)
    for (const payload of parsed) {
      if (existingUids.has(payload.uid)) {
        stats.items.skipped += 1
        addConflict(conflicts, `item:#${payload.number} (kept existing)`)
      } else {
        stats.items.added += 1
      }
    }
    return
  }
  const existingUids = existingItemUids(dbFile)
  if (parsed.every((payload) => existingUids.has(payload.uid))) {
    for (const payload of parsed) {
      stats.items.skipped += 1
      addConflict(conflicts, `item:#${payload.number} (kept existing)`)
    }
    return
  }
  mkdirSync(dirname(dbFile), { recursive: true })
  const { db } = openBotItemsFile(dbFile)
  try {
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const payload of parsed) {
        const inserted = insertSyncedItem(db, payload, input.targetBotId)
        if (inserted) {
          stats.items.added += 1
        } else {
          stats.items.skipped += 1
          addConflict(conflicts, `item:#${payload.number} (kept existing)`)
        }
      }
      db.exec('COMMIT')
    } catch (error) {
      if (db.isTransaction) {
        db.exec('ROLLBACK')
      }
      throw error
    }
  } finally {
    db.close()
  }
}
