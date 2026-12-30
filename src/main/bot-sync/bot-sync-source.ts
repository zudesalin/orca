import { existsSync, readFileSync } from 'node:fs'
import { lstat, readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  BOT_HOME_MEMORY_DIR,
  BOT_HOME_TOP_LEVEL_FILES,
  sanitizeBotForSync
} from '../../shared/computer-sync/computer-sync-scope'
import { stripBotSyncSecretsDeep } from '../../shared/computer-sync/bot-sync-secrets'
import { isBotSyncHomePath } from '../../shared/computer-sync/bot-sync-paths'
import {
  BOT_SYNC_PACKAGE_MAX_ENTRY_BYTES,
  addBotSyncSkipped,
  type BotSyncPayload,
  type BotSyncPayloadFile,
  type BotSyncSkippedEntry
} from './bot-sync-package-file'
import {
  BOT_SYNC_PACKAGE_MAX_FILES,
  BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES,
  BOT_SYNC_PROTOCOL_VERSION,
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

const BOT_SYNC_HOME_MAX_DIR_DEPTH = 7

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

type FileCollection = {
  files: BotSyncPayloadFile[]
  skipped: BotSyncSkippedEntry[]
  limitReported: boolean
}

async function collectFiles(
  relativeDir: string,
  homeDir: string,
  depth: number,
  out: FileCollection
): Promise<void> {
  if (depth > BOT_SYNC_HOME_MAX_DIR_DEPTH) {
    return
  }
  const entries = await readdir(join(homeDir, ...relativeDir.split('/')), {
    withFileTypes: true
  }).catch(() => [])
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (out.files.length >= BOT_SYNC_PACKAGE_MAX_FILES) {
      if (!out.limitReported) {
        out.limitReported = true
        addBotSyncSkipped(out.skipped, 'files', '*', 'too-many-files')
      }
      return
    }
    const relativePath = `${relativeDir}/${entry.name}`
    if (entry.isSymbolicLink()) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'symlink')
      continue
    }
    if (entry.isDirectory()) {
      await collectFiles(relativePath, homeDir, depth + 1, out)
      continue
    }
    if (!entry.isFile()) {
      continue
    }
    if (!isBotSyncHomePath(relativePath)) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'invalid-path')
      continue
    }
    const path = join(homeDir, ...relativePath.split('/'))
    const stats = await lstat(path).catch(() => null)
    if (!stats || !stats.isFile()) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'unreadable')
      continue
    }
    if (stats.size > BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'too-large')
      continue
    }
    const data = await readFile(path).catch(() => null)
    if (data === null) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'unreadable')
      continue
    }
    if (data.length > BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES) {
      addBotSyncSkipped(out.skipped, 'files', relativePath, 'too-large')
      continue
    }
    out.files.push({ relativePath, data })
  }
}

async function readBotHomeFiles(homeDir: string): Promise<FileCollection> {
  const out: FileCollection = { files: [], skipped: [], limitReported: false }
  for (const name of BOT_HOME_TOP_LEVEL_FILES) {
    const path = join(homeDir, name)
    const stats = await lstat(path).catch(() => null)
    if (!stats) {
      continue
    }
    if (stats.isSymbolicLink()) {
      addBotSyncSkipped(out.skipped, 'files', name, 'symlink')
      continue
    }
    if (!stats.isFile()) {
      continue
    }
    if (stats.size > BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES) {
      addBotSyncSkipped(out.skipped, 'files', name, 'too-large')
      continue
    }
    const data = await readFile(path).catch(() => null)
    if (data === null) {
      addBotSyncSkipped(out.skipped, 'files', name, 'unreadable')
      continue
    }
    if (data.length > BOT_SYNC_PACKAGE_MAX_HOME_FILE_BYTES) {
      addBotSyncSkipped(out.skipped, 'files', name, 'too-large')
      continue
    }
    out.files.push({ relativePath: name, data })
  }
  await collectFiles(BOT_HOME_MEMORY_DIR, homeDir, 0, out)
  return out
}

function readSessions(
  dbFile: string,
  workspaceKey: string
): { sessions: BotSyncSession[]; skipped: BotSyncSkippedEntry[] } {
  if (!existsSync(dbFile)) {
    return { sessions: [], skipped: [] }
  }
  const background = parseBackgroundRunSessionsSync(dirname(dbFile))
  const { db } = openJournalDomainDatabase(dbFile)
  const sessions: BotSyncSession[] = []
  const skipped: BotSyncSkippedEntry[] = []
  try {
    const recordRows = db
      .prepare('SELECT session_id, record_json FROM agent_session_records ORDER BY session_id')
      .all()
    for (const row of recordRows) {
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
        addBotSyncSkipped(skipped, 'sessions', sessionId, 'missing-state')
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
        addBotSyncSkipped(skipped, 'sessions', sessionId, 'unsupported-state')
        continue
      }
      const items: BotSyncRow[] = []
      for (const itemRow of itemRows) {
        const converted = toBotSyncRow(itemRow as Record<string, unknown>)
        if (!converted || typeof converted.item_id !== 'string') {
          addBotSyncSkipped(skipped, 'messages', sessionId, 'unsupported-row')
          continue
        }
        items.push(converted)
      }
      if (items.length === 0) {
        continue
      }
      const recordJson = String(row.record_json)
      if (Buffer.byteLength(recordJson, 'utf8') > BOT_SYNC_PACKAGE_MAX_ENTRY_BYTES) {
        addBotSyncSkipped(skipped, 'sessions', sessionId, 'too-large')
        continue
      }
      if (Buffer.byteLength(JSON.stringify(items), 'utf8') > BOT_SYNC_PACKAGE_MAX_ENTRY_BYTES) {
        addBotSyncSkipped(skipped, 'sessions', sessionId, 'too-large')
        continue
      }
      sessions.push({
        sessionId,
        recordJson,
        chatState,
        items
      })
    }
    return { sessions, skipped }
  } catch (error) {
    if (error instanceof BotSyncError) {
      throw error
    }
    if (error instanceof Error && /no such table/iu.test(error.message)) {
      return { sessions: [], skipped }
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

function readItems(dbFile: string, botId: string, skipped: BotSyncSkippedEntry[]): unknown[] {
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
    const items: unknown[] = []
    for (const row of rows) {
      try {
        items.push(readItemPayload(db, row as Record<string, unknown>))
      } catch {
        addBotSyncSkipped(
          skipped,
          'items',
          String((row as { uid?: unknown }).uid ?? '*'),
          'unreadable'
        )
      }
    }
    return items
  } catch (error) {
    if (error instanceof Error && /no such table/iu.test(error.message)) {
      return []
    }
    throw error
  } finally {
    db.close()
  }
}

/** Snapshots one local bot into a package payload for an append-only push to another paired computer. */
export async function buildBotSyncPackage(
  deps: BotSyncDeps,
  request: BotSyncRequest
): Promise<BotSyncPayload> {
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
  const skipped: BotSyncSkippedEntry[] = []
  const itemsSkipped: BotSyncSkippedEntry[] = []
  const [homeFiles, sessionData, items] = await Promise.all([
    scopes.botConfig
      ? readBotHomeFiles(homeDir)
      : Promise.resolve<FileCollection>({
          files: [],
          skipped: [],
          limitReported: false
        }),
    Promise.resolve(
      scopes.conversations
        ? readSessions(
            deps.paths.agentSessionDbFile(),
            folderWorkspaceKey(source.folderWorkspaceId)
          )
        : { sessions: [], skipped: [] }
    ),
    Promise.resolve(
      scopes.items ? readItems(deps.paths.botItemsFile(), source.id, itemsSkipped) : []
    )
  ])
  skipped.push(...homeFiles.skipped, ...sessionData.skipped, ...itemsSkipped)
  const sanitized = sanitizeBotForSync(source)
  if (!sanitized) {
    throw new BotSyncError('invalid_bot_payload', 'The source bot settings could not be read.')
  }
  const botPayload = stripBotSyncSecretsDeep(sanitized)
  return {
    source: { botId: source.id, botName: source.name },
    target: { botId: request.targetBotId, createIfMissing: request.createIfMissing },
    scopes,
    bot: botPayload,
    files: homeFiles.files,
    sessions: sessionData.sessions,
    items,
    skipped
  }
}

export const BOT_SYNC_SOURCE_PROTOCOL_VERSION = BOT_SYNC_PROTOCOL_VERSION
