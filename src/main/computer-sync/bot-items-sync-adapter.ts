import { existsSync } from 'node:fs'
import SyncDatabase from '../sqlite/sync-database'
import { itemSyncKey, parseItemSyncKey } from '../../shared/computer-sync/computer-sync-scope'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import {
  actorKindOf,
  eventFingerprint,
  numberOf,
  parseJsonColumn,
  parseItemPayload,
  readItemPayload,
  textOf,
  type SyncedItemPayload
} from './bot-items-sync-payload'

export type BotItemsSyncAdapterOptions = {
  botItemsFile: () => string
}

function deleteItem(db: SyncDatabase, uid: string): void {
  db.prepare('DELETE FROM active_item_links WHERE item_uid = ?').run(uid)
  db.prepare('DELETE FROM item_events WHERE item_uid = ?').run(uid)
  db.prepare('DELETE FROM item_links WHERE item_uid = ?').run(uid)
  db.prepare('DELETE FROM items WHERE uid = ?').run(uid)
}

function upsertItem(db: SyncDatabase, payload: SyncedItemPayload): void {
  const existing = db
    .prepare(
      'SELECT number, version, created_at, updated_at, last_activity_at FROM items WHERE uid = ?'
    )
    .get(payload.uid)
  let number = payload.number
  const holder = db.prepare('SELECT uid FROM items WHERE number = ?').get(payload.number)
  if (holder && textOf(holder.uid) !== payload.uid) {
    const newest = db.prepare('SELECT COALESCE(MAX(number), 0) AS newest FROM items').get()
    number = numberOf(newest?.newest) + 1
  }
  const insertEvent = db.prepare(
    `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
     VALUES (?, ?, ?, ?, NULL, 0, ?)`
  )
  const knownFingerprints = new Set<string>()
  for (const row of db
    .prepare('SELECT id, kind, actor, data, created_at FROM item_events WHERE item_uid = ?')
    .all(payload.uid)) {
    knownFingerprints.add(
      eventFingerprint({
        kind: textOf(row.kind),
        actor: parseJsonColumn(row.actor),
        data: parseJsonColumn(row.data) ?? {},
        createdAt: numberOf(row.created_at)
      })
    )
  }
  for (const event of payload.events) {
    const actual = eventFingerprint(event)
    if (actual !== event.fingerprint || knownFingerprints.has(actual)) {
      continue
    }
    insertEvent.run(
      payload.uid,
      event.kind,
      JSON.stringify(event.actor ?? null),
      JSON.stringify(event.data ?? {}),
      event.createdAt
    )
    knownFingerprints.add(actual)
  }

  const fingerprintToId = new Map<string, number>()
  let lastEventId = 0
  let othersLastEventId = 0
  let latestEventAt = 0
  for (const row of db
    .prepare(
      'SELECT id, kind, actor, data, created_at FROM item_events WHERE item_uid = ? ORDER BY id'
    )
    .all(payload.uid)) {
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
  const previousVersion = existing ? numberOf(existing.version) : 0
  const version = previousVersion + 1
  const createdAt = existing ? numberOf(existing.created_at) : payload.createdAt
  const updatedAt = Math.max(payload.updatedAt, existing ? numberOf(existing.updated_at) : 0)
  const lastActivityAt = Math.max(
    payload.lastActivityAt,
    existing ? numberOf(existing.last_activity_at) : 0,
    latestEventAt
  )
  const sourceJson = JSON.stringify(payload.source ?? null)
  const madeByJson = JSON.stringify(payload.madeBy ?? null)
  const actsForJson =
    payload.actsForAccounts === null || payload.actsForAccounts === undefined
      ? null
      : JSON.stringify(payload.actsForAccounts)
  const values = [
    number,
    payload.ownerBotId,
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
    version,
    lastEventId,
    lastActivityAt,
    updatedAt,
    payload.closedAt,
    othersLastEventId,
    payload.assigneeKind,
    resolveEvent(payload.reassignEventFingerprint),
    actsForJson
  ]
  if (existing) {
    db.prepare(
      `UPDATE items SET number = ?, owner_bot_id = ?, chat_id = ?, source = ?, made_by = ?, title = ?,
         description = ?, done_means = ?, status = ?, question_event = ?, wait_event = ?, close_note = ?,
         snoozed_until = ?, version = ?, last_event_id = ?, last_activity_at = ?, updated_at = ?,
         closed_at = ?, others_last_event_id = ?, assignee_kind = ?, reassign_event = ?, acts_for_accounts = ?
       WHERE uid = ?`
    ).run(...(values as never[]), payload.uid)
  } else {
    db.prepare(
      `INSERT INTO items (number, owner_bot_id, chat_id, source, made_by, title, description, done_means,
         status, question_event, wait_event, close_note, snoozed_until, version, last_event_id,
         last_activity_at, updated_at, closed_at, others_last_event_id, assignee_kind, reassign_event,
         acts_for_accounts, uid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...(values as never[]), payload.uid, createdAt)
  }
  const insertLink = db.prepare(
    `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, ?, ?, ?)
     ON CONFLICT (item_uid, kind, ref) DO NOTHING`
  )
  for (const link of payload.links) {
    insertLink.run(payload.uid, link.kind, link.ref, lastEventId)
  }
}

/**
 * Bot items in bot-items.sqlite: item state, the event log and links. Imported events are inserted
 * with mail NULL and action 0 so they never trigger a second outgoing notification, and event ids
 * are remapped to this database's sequence.
 */
export function createBotItemsSyncAdapter(
  options: BotItemsSyncAdapterOptions
): ComputerSyncAdapter {
  return {
    kind: 'item',
    async snapshot(): Promise<SnapshotRecord[]> {
      const file = options.botItemsFile()
      if (!existsSync(file)) {
        return []
      }
      const db = new SyncDatabase(file, { readonly: true, fileMustExist: true, timeout: 5000 })
      try {
        const rows = db
          .prepare(
            `SELECT uid, number, owner_bot_id, chat_id, source, made_by, title, description, done_means,
               status, close_note, snoozed_until, assignee_kind, acts_for_accounts, question_event,
               wait_event, reassign_event, created_at, updated_at, closed_at, last_activity_at
             FROM items ORDER BY uid`
          )
          .all()
        return rows.map((row) => {
          const payload = readItemPayload(db, row)
          return { key: itemSyncKey(payload.uid), kind: 'item', payload }
        })
      } finally {
        db.close()
      }
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const uid = parseItemSyncKey(record.key)
      if (!uid) {
        return 'skipped'
      }
      const file = options.botItemsFile()
      if (!existsSync(file)) {
        return 'unmapped'
      }
      const db = new SyncDatabase(file, { timeout: 5000 })
      try {
        db.exec('BEGIN IMMEDIATE')
        try {
          if (record.deleted) {
            deleteItem(db, uid)
            db.exec('COMMIT')
            return 'removed'
          }
          const payload = parseItemPayload(record.payload)
          if (!payload || payload.uid !== uid) {
            db.exec('ROLLBACK')
            return 'skipped'
          }
          upsertItem(db, payload)
          db.exec('COMMIT')
          return 'applied'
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
  }
}
