import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  isSafeSessionArchiveId,
  parseSessionPartPayload,
  parseSessionPartSyncKey,
  sessionPartSyncKey,
  SESSION_MAX_PARTS,
  type SessionArchiveItem
} from '../../shared/computer-sync/computer-sync-session'
import SyncDatabase from '../sqlite/sync-database'
import { canonicalJson, sha256Hex } from './sync-record'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import type { SessionArchiveStore } from './session-archive-store'
import {
  botHomes,
  buildParts,
  convertItem,
  isObject,
  numberOf,
  optionalText,
  parseBackgroundRunSessions,
  SOURCE_CACHE_FILE,
  textOf,
  titleOf,
  type NativeCandidate,
  type NativeState
} from './session-native-convert'

export type SessionSyncAdapterOptions = {
  store: RuntimeStore | null
  agentSessionDbFile: () => string
  sessionStore: SessionArchiveStore
  deviceName: () => string
  now?: () => number
}

type SourceCacheEntry = { signature: string; snapshotHash: string }
type SourceCache = Record<string, SourceCacheEntry>
export function createSessionSyncAdapter(options: SessionSyncAdapterOptions): ComputerSyncAdapter {
  const { sessionStore } = options
  let sourceCache: SourceCache | null = null
  let cacheLoaded = false
  let lastScanKey: string | null = null
  const cacheFile = join(sessionStore.root, SOURCE_CACHE_FILE)

  const loadCache = async (): Promise<SourceCache> => {
    if (sourceCache && cacheLoaded) {
      return sourceCache
    }
    let parsed: unknown = null
    try {
      parsed = JSON.parse(await readFile(cacheFile, 'utf8'))
    } catch {
      parsed = null
    }
    const cache: SourceCache = {}
    if (isObject(parsed)) {
      for (const [sessionId, entry] of Object.entries(parsed)) {
        if (
          isSafeSessionArchiveId(sessionId) &&
          isObject(entry) &&
          typeof entry.signature === 'string' &&
          typeof entry.snapshotHash === 'string'
        ) {
          cache[sessionId] = { signature: entry.signature, snapshotHash: entry.snapshotHash }
        }
      }
    }
    sourceCache = cache
    cacheLoaded = true
    return cache
  }

  const saveCache = async (cache: SourceCache): Promise<void> => {
    await mkdir(sessionStore.root, { recursive: true })
    const temp = `${cacheFile}.${process.pid}.tmp`
    const json = `${JSON.stringify(cache)}\n`
    await writeFile(temp, json, 'utf8')
    try {
      await rename(temp, cacheFile)
    } catch {
      await rm(temp, { force: true })
      await writeFile(cacheFile, json, 'utf8')
    }
  }

  const refresh = async (): Promise<void> => {
    const dbFile = options.agentSessionDbFile()
    const dbStats = await stat(dbFile).catch(() => null)
    if (!dbStats) {
      return
    }
    const walStats = await stat(`${dbFile}-wal`).catch(() => null)
    const scanKey = `${dbStats.mtimeMs}:${dbStats.size}:${walStats?.mtimeMs ?? 0}:${walStats?.size ?? 0}`
    const cache = await loadCache()
    if (lastScanKey === scanKey) {
      return
    }
    lastScanKey = scanKey
    let cacheChanged = false
    let db: SyncDatabase | null = null
    try {
      db = new SyncDatabase(dbFile, { readonly: true, fileMustExist: true, timeout: 5000 })
      const bots = botHomes(options.store?.getBots?.() ?? [])
      const deleted: string[] = []
      const candidates: NativeCandidate[] = []
      db.exec('BEGIN')
      try {
        const records = db
          .prepare('SELECT session_id, record_json FROM agent_session_records')
          .all()
        const stateRows = db
          .prepare(
            'SELECT session_id, epoch, last_sequence, last_activity_at FROM journal_chat_state'
          )
          .all()
        const states = new Map<string, NativeState>()
        for (const row of stateRows) {
          const epoch = optionalText(row.epoch)
          if (!epoch) {
            continue
          }
          states.set(textOf(row.session_id), {
            epoch,
            lastSequence: numberOf(row.last_sequence) ?? 0,
            lastActivityAt: numberOf(row.last_activity_at) ?? 0
          })
        }
        const recordIds = new Set(records.map((row) => textOf(row.session_id)))
        const background = parseBackgroundRunSessions(
          await readFile(join(dirname(dbFile), 'bot-look-around.json'), 'utf8').catch(() => null)
        )
        for (const sessionId of Object.keys(cache)) {
          if (!recordIds.has(sessionId) || background.has(sessionId)) {
            deleted.push(sessionId)
          }
        }
        for (const row of records) {
          const sessionId = textOf(row.session_id)
          if (!isSafeSessionArchiveId(sessionId) || background.has(sessionId)) {
            continue
          }
          let record: unknown
          try {
            record = JSON.parse(String(row.record_json)) as unknown
          } catch {
            continue
          }
          if (!isObject(record)) {
            continue
          }
          const location = isObject(record.location) ? record.location : null
          const bot = location ? bots.get(textOf(location.workspaceId)) : undefined
          if (!bot) {
            continue
          }
          const lease = isObject(record.lease) ? record.lease : null
          if (lease?.claimStatus !== 'released') {
            continue
          }
          const state = states.get(sessionId)
          const updatedAt = numberOf(record.updatedAt)
          if (!state || updatedAt === null) {
            continue
          }
          const signature = `${updatedAt}:${numberOf(lease.runtimeFence) ?? 0}:${state.epoch}:${state.lastSequence}`
          const cached = cache[sessionId]
          if (
            cached?.signature === signature &&
            (cached.snapshotHash === '' ||
              (await sessionStore.hasCompleteSnapshot(sessionId, cached.snapshotHash)))
          ) {
            continue
          }
          const rows = db
            .prepare(
              `SELECT item_id, kind, message_role, payload_json FROM journal_items
               WHERE session_id = ? AND epoch = ? AND hidden = 0 ORDER BY ordinal`
            )
            .all(sessionId, state.epoch)
          candidates.push({ sessionId, signature, record, bot, state, rows })
        }
        db.exec('COMMIT')
      } catch (error) {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
        throw error
      } finally {
        db.close()
        db = null
      }
      for (const sessionId of deleted) {
        await sessionStore.deleteSession(sessionId)
        delete cache[sessionId]
        cacheChanged = true
      }
      for (const candidate of candidates) {
        const items = candidate.rows
          .map(convertItem)
          .filter((item): item is SessionArchiveItem => item !== null)
        if (items.length === 0) {
          await sessionStore.deleteSession(candidate.sessionId)
          cache[candidate.sessionId] = { signature: candidate.signature, snapshotHash: '' }
          cacheChanged = true
          continue
        }
        const title = titleOf(candidate.record, items, candidate.bot.botName)
        const agent =
          optionalText(candidate.record.provider) ?? optionalText(candidate.record.agent) ?? 'agent'
        const snapshotHash = sha256Hex(
          canonicalJson({
            sessionId: candidate.sessionId,
            botId: candidate.bot.botId,
            botName: candidate.bot.botName,
            title,
            agent,
            updatedAt: numberOf(candidate.record.updatedAt) ?? candidate.state.lastActivityAt,
            items
          })
        )
        const parts = buildParts({
          sessionId: candidate.sessionId,
          snapshotHash,
          bot: candidate.bot,
          title,
          agent,
          record: candidate.record,
          state: candidate.state,
          items,
          capturedAt: options.now?.() ?? Date.now(),
          sourceDeviceName: options.deviceName()
        })
        if (!parts) {
          console.warn(
            `[computer-sync] chat ${candidate.sessionId} exceeds ${SESSION_MAX_PARTS} archive parts; keeping its previous snapshot`
          )
          const previous = cache[candidate.sessionId]
          cache[candidate.sessionId] = {
            signature: candidate.signature,
            snapshotHash: previous && previous.snapshotHash ? previous.snapshotHash : ''
          }
          cacheChanged = true
          continue
        }
        await sessionStore.replaceSessionParts(candidate.sessionId, parts)
        cache[candidate.sessionId] = { signature: candidate.signature, snapshotHash }
        cacheChanged = true
      }
      if (cacheChanged) {
        await saveCache(cache)
      }
    } catch (error) {
      lastScanKey = null
      if (isObject(error) && error.code === 'SQLITE_BUSY') {
        console.warn('[computer-sync] chat store busy; will retry')
        return
      }
      throw error
    } finally {
      if (db) {
        db.close()
      }
    }
  }

  return {
    kind: 'session',
    async snapshot(): Promise<SnapshotRecord[]> {
      await refresh()
      const parts = await sessionStore.listParts()
      return parts.map(({ payload }) => ({
        key: sessionPartSyncKey(payload.sessionId, payload.partIndex),
        kind: 'session',
        payload
      }))
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const parsed = parseSessionPartSyncKey(record.key)
      if (!parsed) {
        return 'skipped'
      }
      if (record.deleted) {
        await sessionStore.deletePart(parsed.sessionId, parsed.partIndex)
        return 'removed'
      }
      const payload = parseSessionPartPayload(record.payload)
      if (
        !payload ||
        payload.sessionId !== parsed.sessionId ||
        payload.partIndex !== parsed.partIndex
      ) {
        return 'skipped'
      }
      await sessionStore.writePart(parsed.sessionId, payload.partIndex, payload)
      return 'applied'
    }
  }
}
