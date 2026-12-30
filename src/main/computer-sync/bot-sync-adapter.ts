import { join } from 'node:path'
import { BotSchema } from '../../shared/bots/core/bot-record-schemas'
import type { Bot } from '../../shared/bot-types'
import {
  botSyncKey,
  mergeBotPayload,
  parseBotSyncKey,
  sanitizeBotForSync
} from '../../shared/computer-sync/computer-sync-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { botHomeFolder, localBotHomeFilesystem, writeBotHome } from '../bots/workspaces/bot-home'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'
import type { StoredSyncRecord } from './sync-state'
import { canonicalJson } from './sync-record'

export type BotSyncAdapterOptions = {
  store: RuntimeStore | null
  botsRoot: () => string
}

const FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

async function chooseBotFolder(
  preferred: string,
  botId: string,
  botsRoot: string
): Promise<string> {
  const base = FOLDER_PATTERN.test(preferred) ? preferred : `bot-${botId.slice(0, 8)}`
  for (let suffix = 1; suffix < 1_000; suffix += 1) {
    const candidate = suffix === 1 ? base : `${base}-${suffix}`
    const ownership = await localBotHomeFilesystem.readText(join(botsRoot, candidate, 'bot.json'))
    if (ownership === null) {
      return candidate
    }
    try {
      const record: unknown = JSON.parse(ownership)
      if (typeof record === 'object' && record !== null && 'id' in record && record.id === botId) {
        return candidate
      }
    } catch {
      // A damaged bot.json is treated as another bot's home and skipped.
    }
  }
  return `${base}-${botId.slice(0, 8)}`
}

function normalizePathForCompare(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

async function ensureHomeWorkspace(
  store: RuntimeStore,
  botsRoot: string,
  bot: Pick<Bot, 'id' | 'name' | 'agent'>,
  folder: string,
  local: Bot | null
): Promise<string | null> {
  const homePath = botHomeFolder({ folder }, botsRoot)
  if (local?.folderWorkspaceId && store.getFolderWorkspaces) {
    const existing = store
      .getFolderWorkspaces()
      .find((entry) => entry.id === local.folderWorkspaceId)
    if (existing) {
      return existing.id
    }
  }
  if (!store.getFolderWorkspaces || !store.createFolderWorkspace) {
    return null
  }
  const comparable = normalizePathForCompare(homePath)
  const match = store
    .getFolderWorkspaces()
    .find((entry) => normalizePathForCompare(entry.folderPath) === comparable)
  if (match) {
    return match.id
  }
  if (!store.getProjectGroups || !store.createProjectGroup) {
    return null
  }
  let group = store
    .getProjectGroups()
    .find(
      (entry) =>
        !entry.connectionId &&
        typeof entry.parentPath === 'string' &&
        normalizePathForCompare(entry.parentPath) === normalizePathForCompare(botsRoot)
    )
  if (!group) {
    group = store.createProjectGroup({
      name: 'Bots',
      parentPath: botsRoot,
      createdFrom: 'manual'
    })
  }
  const workspace = store.createFolderWorkspace({
    projectGroupId: group.id,
    name: bot.name,
    folderPath: homePath,
    ...(isTuiAgent(bot.agent) ? { createdWithAgent: bot.agent } : {})
  })
  return workspace.id
}

/**
 * Bot definitions, avatars, presets and configuration by bot id. Local ids, session pointers and
 * account grants stay on their computer; the home folder and workspace are recreated here under
 * this computer's bots root.
 */
export function createBotSyncAdapter(options: BotSyncAdapterOptions): ComputerSyncAdapter {
  const { store } = options
  return {
    kind: 'bot',
    async snapshot(): Promise<SnapshotRecord[]> {
      const bots = store?.getBots?.() ?? []
      const records: SnapshotRecord[] = []
      for (const bot of bots) {
        const payload = sanitizeBotForSync(bot)
        if (!payload) {
          continue
        }
        records.push({ key: botSyncKey(bot.id), kind: 'bot', payload })
      }
      return records
    },
    async apply(record: StoredSyncRecord): Promise<SyncApplyResult> {
      const id = parseBotSyncKey(record.key)
      if (!id) {
        return 'skipped'
      }
      const local = store?.getBots?.().find((bot) => bot.id === id) ?? null
      if (record.deleted) {
        if (!store?.removeBot) {
          return 'unmapped'
        }
        if (local) {
          store.removeBot({ id, hostId: LOCAL_EXECUTION_HOST_ID })
        }
        return 'removed'
      }
      if (!store?.getBots || !store.saveBot) {
        return 'unmapped'
      }
      const merged = mergeBotPayload(local, record.payload)
      if (!merged) {
        return 'skipped'
      }
      const parsed = BotSchema.safeParse({
        ...merged,
        hostId: LOCAL_EXECUTION_HOST_ID,
        folderWorkspaceId: local?.folderWorkspaceId ?? 'pending',
        folder: local?.folder ?? 'pending'
      })
      if (!parsed.success) {
        return 'skipped'
      }
      const remote = parsed.data
      const botsRoot = options.botsRoot()
      const slug = remote.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-')
        .replace(/^-+|-+$/gu, '')
      const folder = local?.folder
        ? local.folder
        : await chooseBotFolder(slug.length > 0 ? slug : remote.folder, id, botsRoot)
      const folderWorkspaceId = await ensureHomeWorkspace(
        store,
        botsRoot,
        { id, name: remote.name, agent: remote.agent },
        folder,
        local
      )
      if (!folderWorkspaceId) {
        return 'unmapped'
      }
      const bot: Bot = { ...remote, folder, folderWorkspaceId }
      await writeBotHome(localBotHomeFilesystem, botHomeFolder(bot, botsRoot), bot)
      store.saveBot(bot)
      const readBack = store.getBots().find((entry) => entry.id === id)
      const readPayload = readBack ? sanitizeBotForSync(readBack) : null
      return canonicalJson(readPayload) === canonicalJson(record.payload) ? 'applied' : 'skipped'
    }
  }
}
