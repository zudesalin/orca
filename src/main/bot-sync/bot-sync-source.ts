import { existsSync, readFileSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  BOT_HOME_MAX_FILE_BYTES,
  BOT_HOME_MEMORY_DIR,
  BOT_HOME_TOP_LEVEL_FILES,
  isSyncableBotHomePath,
  sanitizeBotForSync
} from '../../shared/computer-sync/computer-sync-scope'
import { stripBotSyncSecretsDeep } from '../../shared/computer-sync/bot-sync-secrets'
import {
  BOT_SYNC_MAX_FILES,
  BOT_SYNC_MAX_ITEMS_PER_SESSION,
  BOT_SYNC_MAX_SESSIONS,
  BOT_SYNC_MAX_TOTAL_ITEMS,
  BOT_SYNC_PROTOCOL_VERSION,
  type BotSyncFile,
  type BotSyncPackage,
  type BotSyncRequest,
  type BotSyncRow,
  type BotSyncSession
} from '../../shared/computer-sync/bot-sync-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { botHomeFolder } from '../bots/workspaces/bot-home'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import SyncDatabase from '../sqlite/sync-database'
import { parseBackgroundRunSessions } from '../computer-sync/session-native-convert'
import { readItemPayload } from '../computer-sync/bot-items-sync-payload'
import { BotSyncError } from './bot-sync-error'
import { toBotSyncRow } from './bot-sync-row-codec'

export type BotSyncPaths = {
  botsRoot: () => string
  agentSessionDbFile: () => string
  botItemsFile: () => string
}

export type BotSyncDeps = {
  store: RuntimeStore | null
  paths: BotSyncPaths
  now?: () => number
}

async function collectFiles(
  relativeDir: string,
  homeDir: string,
  depth: number,
  out: BotSyncFile[]
): Promise<void> {
  if (depth > 4 || out.length >= BOT_SYNC_MAX_FILES) {
    return
  }
  const entries = await readdir(join(homeDir, relativeDir), { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    if (out.length >= BOT_SYNC_MAX_FILES) {
      return
    }
    if (entry.isSymbolicLink()) {
      continue
    }
    const relativePath = `${relativeDir}/${entry.name}`
    if (entry.isDirectory()) {
      await collectFiles(relativePath, homeDir, depth + 1, out)
      continue
    }
    if (!entry.isFile() || !isSyncableBotHomePath(relativePath)) {
      continue
    }
    const path = join(homeDir, relativePath)
    const stats = await lstat(path).catch(() => null)
    if (!stats || !stats.isFile() || stats.size > BOT_HOME_MAX_FILE_BYTES) {
      continue
    }
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text === null || Buffer.byteLength(text, 'utf8') > BOT_HOME_MAX_FILE_BYTES) {
      continue
    }
    out.push({ relativePath, text })
  }
}

async function readBotHomeFiles(homeDir: string): Promise<BotSyncFile[]> {
  const files: BotSyncFile[] = []
  for (const name of BOT_HOME_TOP_LEVEL_FILES) {
    const path = join(homeDir, name)
    const stats = await lstat(path).catch(() => null)
    if (!stats || !stats.isFile() || stats.size > BOT_HOME_MAX_FILE_BYTES) {
      continue
    }
    const text = await readFile(path, 'utf8').catch(() => null)
    if (text !== null && Buffer.byteLength(text, 'utf8') <= BOT_HOME_MAX_FILE_BYTES) {
      files.push({ relativePath: name, text })
    }
  }
  await collectFiles(BOT_HOME_MEMORY_DIR, homeDir, 0, files)
  return files.slice(0, BOT_SYNC_MAX_FILES)
}

function readSessions(dbFile: string, workspaceKey: string): BotSyncSession[] {
  if (!existsSync(dbFile)) {
    return []
  }
  const background = parseBackgroundRunSessionsSync(dirname(dbFile))
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    const recordRows = db
      .prepare('SELECT session_id, record_json FROM agent_session_records ORDER BY session_id')
      .all()
    const sessions: BotSyncSession[] = []
    let totalItems = 0
    for (const row of recordRows) {
      if (sessions.length >= BOT_SYNC_MAX_SESSIONS) {
        break
      }
      const sessionId = String(row.session_id ?? '')
      if (!sessionId || background.has(sessionId)) {
        continue
      }
      let record: unknown
      try {
        record = JSON.parse(String(row.record_json))
      } catch {
        continue
      }
      if (typeof record !== 'object' || record === null || Array.isArray(record)) {
        continue
      }
      const location = (record as { location?: unknown }).location
      if (
        typeof location !== 'object' ||
        location === null ||
        (location as { workspaceId?: unknown }).workspaceId !== workspaceKey
      ) {
        continue
      }
      const stateRow = db
        .prepare('SELECT * FROM journal_chat_state WHERE session_id = ?')
        .get(sessionId)
      if (!stateRow || typeof stateRow.epoch !== 'string' || stateRow.epoch.length === 0) {
        continue
      }
      const itemRows = db
        .prepare(
          `SELECT * FROM journal_items
           WHERE session_id = ? AND epoch = ?
           ORDER BY sequence, sequence_index, ordinal, item_id`
        )
        .all(sessionId, stateRow.epoch)
      if (itemRows.length === 0) {
        continue
      }
      const chatState = toBotSyncRow(stateRow as Record<string, unknown>)
      if (!chatState) {
        continue
      }
      const items: BotSyncRow[] = []
      for (const itemRow of itemRows) {
        const converted = toBotSyncRow(itemRow as Record<string, unknown>)
        if (!converted || typeof converted.item_id !== 'string') {
          continue
        }
        items.push(converted)
      }
      if (items.length === 0) {
        continue
      }
      sessions.push({
        sessionId,
        recordJson: String(row.record_json),
        chatState,
        items
      })
      totalItems += items.length
      if (totalItems > BOT_SYNC_MAX_TOTAL_ITEMS || items.length > BOT_SYNC_MAX_ITEMS_PER_SESSION) {
        throw new BotSyncError(
          'bot_sync_too_large',
          'This bot has too many chat messages to sync in one request.'
        )
      }
    }
    return sessions
  } catch (error) {
    if (error instanceof BotSyncError) {
      throw error
    }
    if (error instanceof Error && /no such table/iu.test(error.message)) {
      return []
    }
    throw error
  } finally {
    db.close()
  }
}

function parseBackgroundRunSessionsSync(dbDirectory: string): Set<string> {
  try {
    const raw = readFileSync(join(dbDirectory, 'bot-look-around.json'), 'utf8')
    return parseBackgroundRunSessions(raw)
  } catch {
    return new Set<string>()
  }
}

function readItems(dbFile: string, botId: string): unknown[] {
  if (!existsSync(dbFile)) {
    return []
  }
  const db = new SyncDatabase(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    const rows = db
      .prepare(
        `SELECT uid, number, owner_bot_id, chat_id, source, made_by, title, description, done_means,
           status, close_note, snoozed_until, assignee_kind, acts_for_accounts, question_event,
           wait_event, reassign_event, created_at, updated_at, closed_at, last_activity_at
         FROM items WHERE owner_bot_id = ? ORDER BY created_at, number`
      )
      .all(botId)
    return rows.map((row) => readItemPayload(db, row as Record<string, unknown>))
  } catch (error) {
    if (error instanceof Error && /no such table/iu.test(error.message)) {
      return []
    }
    throw error
  } finally {
    db.close()
  }
}

/** Snapshots one local bot for a one-way append-only push to another paired computer. */
export async function buildBotSyncPackage(
  deps: BotSyncDeps,
  request: BotSyncRequest
): Promise<BotSyncPackage> {
  const source = deps.store?.getBots?.().find((bot) => bot.id === request.sourceBotId)
  if (!source) {
    throw new BotSyncError('source_bot_missing', 'The source bot was not found on this computer.')
  }
  if (source.hostId !== LOCAL_EXECUTION_HOST_ID) {
    throw new BotSyncError(
      'source_bot_not_local',
      'Only a bot on this computer can be synced to another computer.'
    )
  }
  const scopes = request.scopes
  const homeDir = botHomeFolder(source, deps.paths.botsRoot())
  const [files, sessions, items] = await Promise.all([
    scopes.botConfig ? readBotHomeFiles(homeDir) : Promise.resolve([]),
    Promise.resolve(
      scopes.conversations
        ? readSessions(
            deps.paths.agentSessionDbFile(),
            folderWorkspaceKey(source.folderWorkspaceId)
          )
        : []
    ),
    Promise.resolve(scopes.items ? readItems(deps.paths.botItemsFile(), source.id) : [])
  ])
  let botPayload: unknown
  const sanitized = sanitizeBotForSync(source)
  if (!sanitized) {
    throw new BotSyncError('invalid_bot_payload', 'The source bot settings could not be read.')
  }
  botPayload = stripBotSyncSecretsDeep(sanitized)
  return {
    source: { botId: source.id, botName: source.name },
    target: { botId: request.targetBotId, createIfMissing: request.createIfMissing },
    scopes,
    bot: botPayload,
    files,
    sessions,
    items
  }
}

export const BOT_SYNC_SOURCE_PROTOCOL_VERSION = BOT_SYNC_PROTOCOL_VERSION
