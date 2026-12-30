import { existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import type { BotSyncRow, BotSyncSession } from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOT_SYNC_MAX_TOTAL_ITEMS,
  emptyBotSyncStats
} from '../../shared/computer-sync/bot-sync-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import SyncDatabase from '../sqlite/sync-database'
import { numberOf } from '../computer-sync/bot-items-sync-payload'
import { BotSyncError } from './bot-sync-error'
import { fromBotSyncValue } from './bot-sync-row-codec'
import { addConflict, isRecord, parseRecord, type Stats } from './bot-sync-target-shared'

export function recordLocation(
  record: Record<string, unknown>,
  targetWorkspaceId: string
): string | null {
  const location = isRecord(record.location) ? record.location : {}
  const next = {
    ...record,
    location: {
      ...location,
      executionHostId: LOCAL_EXECUTION_HOST_ID,
      wslDistro: null,
      workspaceId: targetWorkspaceId,
      workspaceKind: 'folder'
    }
  }
  return JSON.stringify(next)
}

function sortedItems(session: BotSyncSession): BotSyncRow[] {
  return [...session.items]
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      const ls = typeof left.row.sequence === 'number' ? left.row.sequence : 0
      const rs = typeof right.row.sequence === 'number' ? right.row.sequence : 0
      const li = typeof left.row.sequence_index === 'number' ? left.row.sequence_index : 0
      const ri = typeof right.row.sequence_index === 'number' ? right.row.sequence_index : 0
      const lo = typeof left.row.ordinal === 'number' ? left.row.ordinal : 0
      const ro = typeof right.row.ordinal === 'number' ? right.row.ordinal : 0
      return ls - rs || li - ri || lo - ro || left.index - right.index
    })
    .map(({ row }) => row)
}

function tableColumns(db: SyncDatabase, table: string): Set<string> {
  const rows = db.prepare(`PRAGMA table_info("${table}")`).all()
  return new Set(rows.map((row) => String(row.name)))
}

function insertRow(
  db: SyncDatabase,
  table: string,
  columns: ReadonlySet<string>,
  row: BotSyncRow,
  overrides: Record<string, unknown>
): number {
  const merged: Record<string, unknown> = { ...row, ...overrides }
  const keys: string[] = []
  const values: unknown[] = []
  for (const [key, raw] of Object.entries(merged)) {
    if (!columns.has(key) || raw === undefined) {
      continue
    }
    keys.push(key)
    values.push(fromBotSyncValue(raw))
  }
  if (keys.length === 0) {
    return 0
  }
  const sql = `INSERT INTO "${table}" (${keys.map((key) => `"${key}"`).join(',')}) VALUES (${keys.map(() => '?').join(',')})`
  const result = db.prepare(sql).run(...(values as never[]))
  return Number(result.changes ?? 0)
}

function rewritePayloadSequence(payloadJson: unknown, sequence: number): unknown {
  if (typeof payloadJson !== 'string') {
    return payloadJson
  }
  try {
    const parsed: unknown = JSON.parse(payloadJson)
    if (!isRecord(parsed)) {
      return payloadJson
    }
    return JSON.stringify({ ...parsed, sequence })
  } catch {
    return payloadJson
  }
}

function hasJournalTables(db: SyncDatabase): boolean {
  const row = db
    .prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN ('agent_session_records','journal_chat_state','journal_items')"
    )
    .get()
  return Number(row?.count ?? 0) === 3
}

export function messageCount(rows: readonly BotSyncRow[]): number {
  return rows.filter((row) => row.kind === 'message').length
}

function processNewSession(
  db: SyncDatabase,
  columns: {
    records: Set<string>
    states: Set<string>
    items: Set<string>
  },
  session: BotSyncSession,
  targetWorkspaceId: string,
  stats: Stats,
  conflicts: string[]
): void {
  const record = parseRecord(session.recordJson)
  const epoch = typeof session.chatState.epoch === 'string' ? session.chatState.epoch : ''
  if (!record || !epoch) {
    stats.sessions.skipped += 1
    stats.messages.skipped += messageCount(session.items)
    addConflict(conflicts, `session:${session.sessionId} (invalid data)`)
    return
  }
  const recordJson = recordLocation(record, targetWorkspaceId)
  if (recordJson === null) {
    stats.sessions.skipped += 1
    stats.messages.skipped += messageCount(session.items)
    addConflict(conflicts, `session:${session.sessionId} (invalid location)`)
    return
  }
  insertRow(
    db,
    'agent_session_records',
    columns.records,
    {},
    {
      session_id: session.sessionId,
      record_json: recordJson
    }
  )
  insertRow(db, 'journal_chat_state', columns.states, session.chatState, {
    session_id: session.sessionId,
    workspace_id: targetWorkspaceId
  })
  const seen = new Set<string>()
  for (const item of sortedItems(session)) {
    const itemId = typeof item.item_id === 'string' ? item.item_id : ''
    if (!itemId || seen.has(itemId)) {
      continue
    }
    seen.add(itemId)
    const inserted = insertRow(db, 'journal_items', columns.items, item, {
      session_id: session.sessionId,
      epoch
    })
    if (inserted > 0) {
      if (item.kind === 'message') {
        stats.messages.added += 1
      }
    } else if (item.kind === 'message') {
      stats.messages.skipped += 1
    }
  }
  stats.sessions.added += 1
}

function processExistingSession(
  db: SyncDatabase,
  columns: {
    states: Set<string>
    items: Set<string>
  },
  session: BotSyncSession,
  stateRow: Record<string, unknown>,
  stats: Stats,
  conflicts: string[]
): void {
  const targetEpoch = typeof stateRow.epoch === 'string' ? stateRow.epoch : ''
  if (!targetEpoch) {
    stats.messages.skipped += messageCount(session.items)
    addConflict(conflicts, `session:${session.sessionId} (kept existing)`)
    return
  }
  const existingIds = new Set(
    db
      .prepare('SELECT item_id FROM journal_items WHERE session_id = ? AND epoch = ?')
      .all(session.sessionId, targetEpoch)
      .map((row) => String(row.item_id))
  )
  const extents = db
    .prepare(
      'SELECT COALESCE(MAX(sequence), 0) AS max_sequence, COALESCE(MAX(ordinal), 0) AS max_ordinal FROM journal_items WHERE session_id = ? AND epoch = ?'
    )
    .get(session.sessionId, targetEpoch)
  let maxSequence = numberOf(extents?.max_sequence)
  let maxOrdinal = numberOf(extents?.max_ordinal)
  let appended = 0
  for (const item of sortedItems(session)) {
    const itemId = typeof item.item_id === 'string' ? item.item_id : ''
    if (!itemId) {
      continue
    }
    if (existingIds.has(itemId)) {
      if (item.kind === 'message') {
        stats.messages.skipped += 1
      }
      continue
    }
    maxSequence += 1
    maxOrdinal += 1
    const overrides: Record<string, unknown> = {
      session_id: session.sessionId,
      epoch: targetEpoch,
      sequence: maxSequence,
      ordinal: maxOrdinal
    }
    if ('payload_json' in item) {
      overrides.payload_json = rewritePayloadSequence(item.payload_json, maxSequence)
    }
    const inserted = insertRow(db, 'journal_items', columns.items, item, overrides)
    if (inserted > 0) {
      existingIds.add(itemId)
      appended += 1
      if (item.kind === 'message') {
        stats.messages.added += 1
      }
    } else if (item.kind === 'message') {
      stats.messages.skipped += 1
    }
  }
  if (appended > 0) {
    const oldLast = numberOf(stateRow.last_sequence)
    const oldRetained = numberOf(stateRow.retained_sequence)
    const oldActivity = numberOf(stateRow.last_activity_at)
    const nextLast = Math.max(oldLast, maxSequence)
    const nextRetained = oldRetained >= oldLast ? Math.max(oldRetained, nextLast) : oldRetained
    const nextActivity = Math.max(
      oldActivity,
      numberOf(session.chatState.last_activity_at),
      ...session.items.map((row) => numberOf(row.turn_completed_at))
    )
    db.prepare(
      `UPDATE journal_chat_state
         SET last_sequence = ?, retained_sequence = ?, last_activity_at = ?
       WHERE session_id = ? AND epoch = ?`
    ).run(nextLast, nextRetained, nextActivity, session.sessionId, targetEpoch)
  }
  stats.sessions.skipped += 1
  addConflict(conflicts, `session:${session.sessionId} (kept existing)`)
}

function previewSessionsReadonly(
  dbFile: string,
  sessions: readonly BotSyncSession[],
  stats: Stats,
  conflicts: string[]
): boolean {
  let needsWrite = false
  let db: SyncDatabase | null = null
  try {
    if (existsSync(dbFile)) {
      try {
        db = new SyncDatabase(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
      } catch {
        db = null
      }
    }
    const usable = db && hasJournalTables(db)
    if (!db || !usable) {
      for (const session of sessions) {
        const record = parseRecord(session.recordJson)
        const epoch = typeof session.chatState.epoch === 'string' && session.chatState.epoch
        if (!record || !epoch) {
          stats.sessions.skipped += 1
          stats.messages.skipped += messageCount(session.items)
          addConflict(conflicts, `session:${session.sessionId} (invalid data)`)
          continue
        }
        stats.sessions.added += 1
        stats.messages.added += messageCount(session.items)
        needsWrite = true
      }
      return needsWrite
    }
    for (const session of sessions) {
      const recordRow = db
        .prepare('SELECT 1 AS found FROM agent_session_records WHERE session_id = ?')
        .get(session.sessionId)
      const stateRow = db
        .prepare('SELECT * FROM journal_chat_state WHERE session_id = ?')
        .get(session.sessionId) as Record<string, unknown> | undefined
      if (recordRow || stateRow) {
        if (stateRow) {
          const targetEpoch = typeof stateRow.epoch === 'string' ? stateRow.epoch : ''
          if (targetEpoch) {
            const existingIds = new Set(
              db
                .prepare('SELECT item_id FROM journal_items WHERE session_id = ? AND epoch = ?')
                .all(session.sessionId, targetEpoch)
                .map((row) => String(row.item_id))
            )
            for (const item of session.items) {
              const itemId = typeof item.item_id === 'string' ? item.item_id : ''
              if (!itemId) {
                continue
              }
              if (existingIds.has(itemId)) {
                if (item.kind === 'message') {
                  stats.messages.skipped += 1
                }
              } else {
                needsWrite = true
                if (item.kind === 'message') {
                  stats.messages.added += 1
                }
              }
            }
          } else {
            stats.messages.skipped += messageCount(session.items)
          }
        } else {
          stats.messages.skipped += messageCount(session.items)
        }
        stats.sessions.skipped += 1
        addConflict(conflicts, `session:${session.sessionId} (kept existing)`)
        continue
      }
      const record = parseRecord(session.recordJson)
      const epoch = typeof session.chatState.epoch === 'string' && session.chatState.epoch
      if (!record || !epoch) {
        stats.sessions.skipped += 1
        stats.messages.skipped += messageCount(session.items)
        addConflict(conflicts, `session:${session.sessionId} (invalid data)`)
        continue
      }
      stats.sessions.added += 1
      stats.messages.added += messageCount(session.items)
      needsWrite = true
    }
    return needsWrite
  } finally {
    db?.close()
  }
}

export function mergeSessions(
  dbFile: string,
  sessions: readonly BotSyncSession[],
  targetWorkspaceId: string,
  dryRun: boolean,
  stats: Stats,
  conflicts: string[],
  options: { maxTotalItems?: number | null } = {}
): void {
  if (sessions.length === 0) {
    return
  }
  const maxTotalItems =
    options.maxTotalItems === undefined ? BOT_SYNC_MAX_TOTAL_ITEMS : options.maxTotalItems
  const totalItems = sessions.reduce((sum, session) => sum + session.items.length, 0)
  if (maxTotalItems !== null && totalItems > maxTotalItems) {
    throw new BotSyncError(
      'bot_sync_too_large',
      'This bot has too many chat messages to sync in one request.'
    )
  }
  if (dryRun) {
    previewSessionsReadonly(dbFile, sessions, stats, conflicts)
    return
  }
  const probeStats = emptyBotSyncStats()
  const probeConflicts: string[] = []
  if (!previewSessionsReadonly(dbFile, sessions, probeStats, probeConflicts)) {
    stats.sessions.added += probeStats.sessions.added
    stats.sessions.skipped += probeStats.sessions.skipped
    stats.messages.added += probeStats.messages.added
    stats.messages.skipped += probeStats.messages.skipped
    for (const conflict of probeConflicts) {
      addConflict(conflicts, conflict)
    }
    return
  }
  mkdirSync(dirname(dbFile), { recursive: true })
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    const columns = {
      records: tableColumns(db, 'agent_session_records'),
      states: tableColumns(db, 'journal_chat_state'),
      items: tableColumns(db, 'journal_items')
    }
    db.exec('BEGIN IMMEDIATE')
    try {
      const findRecord = db.prepare(
        'SELECT 1 AS found FROM agent_session_records WHERE session_id = ?'
      )
      const findState = db.prepare('SELECT * FROM journal_chat_state WHERE session_id = ?')
      for (const session of sessions) {
        const recordRow = findRecord.get(session.sessionId)
        const stateRow = findState.get(session.sessionId) as Record<string, unknown> | undefined
        if (recordRow || stateRow) {
          if (stateRow) {
            processExistingSession(db, columns, session, stateRow, stats, conflicts)
          } else {
            stats.sessions.skipped += 1
            stats.messages.skipped += messageCount(session.items)
            addConflict(conflicts, `session:${session.sessionId} (kept existing)`)
          }
          continue
        }
        processNewSession(db, columns, session, targetWorkspaceId, stats, conflicts)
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
