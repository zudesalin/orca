import { lstat, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import {
  BOT_HOME_MAX_FILE_BYTES,
  BOT_HOME_MEMORY_DIR,
  BOT_HOME_TOP_LEVEL_FILES,
  botHomeSyncKey,
  isSyncableBotHomePath,
  parseBotHomeSyncKey
} from '../../shared/computer-sync/computer-sync-scope'
import { botHomeFolder, localBotHomeFilesystem } from '../bots/workspaces/bot-home'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'

export type BotHomeSyncAdapterOptions = {
  store: RuntimeStore | null
  botsRoot: () => string
}

function textFromPayload(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const text = (payload as { text?: unknown }).text
  return typeof text === 'string' ? text : null
}

async function readRegularTextFile(path: string): Promise<string | null> {
  try {
    const stats = await lstat(path)
    if (!stats.isFile() || stats.size > BOT_HOME_MAX_FILE_BYTES) {
      return null
    }
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

async function collectMemoryFiles(
  botId: string,
  homeDir: string,
  relativeDir: string,
  depth: number,
  records: SnapshotRecord[]
): Promise<void> {
  if (depth > 4) {
    return
  }
  let entries
  try {
    entries = await readdir(join(homeDir, relativeDir), { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue
    }
    const relativePath = `${relativeDir}/${entry.name}`
    if (entry.isDirectory()) {
      await collectMemoryFiles(botId, homeDir, relativePath, depth + 1, records)
      continue
    }
    if (!entry.isFile() || !isSyncableBotHomePath(relativePath)) {
      continue
    }
    const text = await readRegularTextFile(join(homeDir, relativePath))
    if (text === null) {
      continue
    }
    records.push({
      key: botHomeSyncKey(botId, relativePath),
      kind: 'bot-home',
      payload: { text }
    })
  }
}

/**
 * The user-authored Markdown in a bot's home: SOUL.md, MEMORY.md and notes under memory/.
 * Generated files (AGENTS.md, CLAUDE.md, bot.json), binaries and large files stay local.
 */
export function createBotHomeSyncAdapter(options: BotHomeSyncAdapterOptions): ComputerSyncAdapter {
  const { store } = options
  return {
    kind: 'bot-home',
    async snapshot(): Promise<SnapshotRecord[]> {
      const bots = store?.getBots?.() ?? []
      const botsRoot = options.botsRoot()
      const records: SnapshotRecord[] = []
      for (const bot of bots) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(bot.folder)) {
          continue
        }
        const homeDir = botHomeFolder(bot, botsRoot)
        for (const file of BOT_HOME_TOP_LEVEL_FILES) {
          const text = await readRegularTextFile(join(homeDir, file))
          if (text === null) {
            continue
          }
          records.push({ key: botHomeSyncKey(bot.id, file), kind: 'bot-home', payload: { text } })
        }
        await collectMemoryFiles(bot.id, homeDir, BOT_HOME_MEMORY_DIR, 0, records)
      }
      return records
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const parsed = parseBotHomeSyncKey(record.key)
      if (!parsed || !isSyncableBotHomePath(parsed.relativePath)) {
        return 'skipped'
      }
      const bot = store?.getBots?.().find((entry) => entry.id === parsed.botId)
      if (!bot || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(bot.folder)) {
        return 'unmapped'
      }
      const botsRoot = options.botsRoot()
      const homeRoot = resolve(botHomeFolder(bot, botsRoot))
      const target = resolve(homeRoot, ...parsed.relativePath.split('/'))
      const inside = relative(homeRoot, target)
      if (inside.length === 0 || inside.startsWith('..') || inside.startsWith(sep)) {
        return 'skipped'
      }
      try {
        const existing = await lstat(target).catch(() => null)
        if (existing?.isSymbolicLink() || existing?.isDirectory()) {
          return 'skipped'
        }
      } catch {
        return 'skipped'
      }
      if (record.deleted) {
        await rm(target, { force: true })
        return 'removed'
      }
      const text = textFromPayload(record.payload)
      if (text === null) {
        return 'skipped'
      }
      if (Buffer.byteLength(text, 'utf8') > BOT_HOME_MAX_FILE_BYTES) {
        return 'skipped'
      }
      await mkdir(dirname(target), { recursive: true })
      await localBotHomeFilesystem.replaceBytes(target, Buffer.from(text, 'utf8'))
      return 'applied'
    }
  }
}
