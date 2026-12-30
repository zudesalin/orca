import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BotSchema } from '../../shared/bots/core/bot-record-schemas'
import type { Bot } from '../../shared/bot-types'
import type {
  BotSyncProtocolVersion,
  BotSyncPushChunkParams,
  BotSyncPushChunkResult,
  BotSyncPushResult
} from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOT_LOCAL_ONLY_KEYS,
  sanitizeBotForSync
} from '../../shared/computer-sync/computer-sync-scope'
import { isBotSyncHomePath } from '../../shared/computer-sync/bot-sync-paths'
import { stripBotSyncSecretsDeep } from '../../shared/computer-sync/bot-sync-secrets'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { isTuiAgent } from '../../shared/agent-launch/catalog/tui-agent-config'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_MAX_CONFLICTS,
  BotSyncPushParams,
  emptyBotSyncStats
} from '../../shared/computer-sync/bot-sync-protocol'
import {
  botHomeFolder,
  isBotsProjectGroup,
  localBotHomeFilesystem,
  writeBotHome,
  type BotHomeFilesystem
} from '../bots/workspaces/bot-home'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { parseItemPayload } from '../computer-sync/bot-items-sync-payload'
import { BotSyncError } from './bot-sync-error'
import { receiveBotSyncJsonChunk } from './bot-sync-chunked-json'
import { mergeItems } from './bot-sync-items'
import type {
  BotSyncPayload,
  BotSyncPayloadFile,
  BotSyncSkippedEntry
} from './bot-sync-package-file'
import { mergeSessions, messageCount } from './bot-sync-sessions'
import { addConflict, isRecord, parseRecord, type Stats } from './bot-sync-target-shared'

export type BotSyncTargetPaths = {
  botsRoot: () => string
  agentSessionDbFile: () => string
  botItemsFile: () => string
}

export type BotSyncTargetDeps = {
  store: RuntimeStore | null
  paths: BotSyncTargetPaths
  filesystem?: BotHomeFilesystem
  now?: () => number
}

const CONFIG_SKIP_KEYS = new Set<string>([...BOT_LOCAL_ONLY_KEYS, 'id', 'firstRun'])
const FOLDER_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

function botSlug(name: string, botId: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  if (FOLDER_PATTERN.test(slug)) {
    return slug
  }
  return `bot-${botId.slice(0, 8)}`
}

async function reserveFolder(
  fs: BotHomeFilesystem,
  botsRoot: string,
  name: string,
  botId: string
): Promise<string> {
  const base = botSlug(name, botId)
  for (let suffix = 1; suffix < 1_000; suffix += 1) {
    const folder = suffix === 1 ? base : `${base}-${suffix}`
    if (await fs.reserveDirectory(botHomeFolder({ folder }, botsRoot))) {
      return folder
    }
  }
  throw new BotSyncError('target_bot_create_failed', 'No free bot folder was available.')
}

function ensureHomeWorkspace(
  store: RuntimeStore,
  botsRoot: string,
  name: string,
  agent: Bot['agent'],
  homePath: string
): string {
  const groups = store.getProjectGroups?.() ?? []
  let group = groups.find((entry) => isBotsProjectGroup(entry, botsRoot))
  if (!group) {
    if (!store.createProjectGroup) {
      throw new BotSyncError('target_store_unavailable', 'This computer cannot store bots.')
    }
    group = store.createProjectGroup({ name: 'Bots', parentPath: botsRoot, createdFrom: 'manual' })
  }
  if (!store.createFolderWorkspace) {
    throw new BotSyncError('target_store_unavailable', 'This computer cannot store bots.')
  }
  const existing = (store.getFolderWorkspaces?.() ?? []).find(
    (entry) => entry.folderPath === homePath
  )
  if (existing) {
    return existing.id
  }
  const workspace = store.createFolderWorkspace({
    projectGroupId: group.id,
    name,
    folderPath: homePath,
    ...(isTuiAgent(agent) ? { createdWithAgent: agent } : {})
  })
  return workspace.id
}

function cleanBotPayload(
  value: unknown,
  fallbackId: string,
  fallbackName: string
): Record<string, unknown> {
  const raw = isRecord(value) ? value : {}
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name : fallbackName
  const sanitized = sanitizeBotForSync({
    ...raw,
    id: typeof raw.id === 'string' && raw.id.length > 0 ? raw.id : fallbackId,
    name
  })
  const cleaned = stripBotSyncSecretsDeep(sanitized ?? { name })
  return isRecord(cleaned) ? cleaned : { name }
}

function settingKeys(payload: Record<string, unknown>): string[] {
  return Object.keys(payload).filter((key) => !CONFIG_SKIP_KEYS.has(key))
}

function buildNewBot(
  payload: Record<string, unknown>,
  targetId: string,
  fallbackName: string,
  folder: string,
  folderWorkspaceId: string,
  now: number
): Bot {
  const source = { ...payload }
  const name =
    typeof source.name === 'string' && source.name.trim().length > 0 ? source.name : fallbackName
  const candidate = {
    ...source,
    id: targetId,
    name,
    hostId: LOCAL_EXECUTION_HOST_ID,
    folder,
    folderWorkspaceId,
    agent: typeof source.agent === 'string' ? source.agent : 'claude',
    avatar: source.avatar ?? null,
    paused: typeof source.paused === 'boolean' ? source.paused : false,
    notifications: isRecord(source.notifications)
      ? source.notifications
      : { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: Array.isArray(source.members) ? source.members : [],
    slack: source.slack ?? null,
    linear: source.linear ?? null,
    github: source.github ?? null,
    chatSessionId: null,
    createdAt: typeof source.createdAt === 'number' ? source.createdAt : now,
    updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : now
  }
  const parsed = BotSchema.safeParse(candidate)
  if (!parsed.success) {
    throw new BotSyncError(
      'target_bot_create_failed',
      'The target bot could not be created from the source settings.'
    )
  }
  return parsed.data
}

function applySkippedEntries(
  skipped: readonly BotSyncSkippedEntry[],
  stats: Stats,
  conflicts: string[]
): void {
  for (const entry of skipped) {
    switch (entry.category) {
      case 'sessions':
        stats.sessions.skipped += entry.count
        addConflict(conflicts, `session:${entry.ref} (${entry.reason})`)
        break
      case 'messages':
        stats.messages.skipped += entry.count
        addConflict(conflicts, `message:${entry.ref} (${entry.reason})`)
        break
      case 'files':
        stats.files.skipped += entry.count
        addConflict(conflicts, `file:${entry.ref} (${entry.reason})`)
        break
      case 'items':
        stats.items.skipped += entry.count
        addConflict(conflicts, `item:${entry.ref} (${entry.reason})`)
        break
    }
  }
}

async function copyMissingFiles(
  deps: BotSyncTargetDeps,
  packageFiles: readonly BotSyncPayloadFile[],
  homeDir: string,
  dryRun: boolean,
  stats: Stats,
  conflicts: string[],
  freshHome = false
): Promise<void> {
  const fs = deps.filesystem ?? localBotHomeFilesystem
  for (const file of packageFiles) {
    if (!isBotSyncHomePath(file.relativePath)) {
      stats.files.skipped += 1
      addConflict(conflicts, `file:${file.relativePath} (invalid path)`)
      continue
    }
    const targetPath = join(homeDir, ...file.relativePath.split('/'))
    const existing =
      !freshHome &&
      (await lstat(targetPath).then(
        () => true,
        () => false
      ))
    if (existing) {
      stats.files.skipped += 1
      addConflict(conflicts, `file:${file.relativePath} (kept existing)`)
      continue
    }
    if (dryRun) {
      stats.files.added += 1
      continue
    }
    try {
      await fs.makeDirectory(dirname(targetPath))
      const written = await fs.writeBytesExclusive(targetPath, file.data)
      if (written) {
        stats.files.added += 1
      } else {
        stats.files.skipped += 1
        addConflict(conflicts, `file:${file.relativePath} (kept existing)`)
      }
    } catch {
      stats.files.skipped += 1
      addConflict(conflicts, `file:${file.relativePath} (unreadable)`)
    }
  }
}

function mergeMissingConfig(
  deps: BotSyncTargetDeps,
  packageBot: unknown,
  targetBot: Bot,
  dryRun: boolean,
  stats: Stats,
  conflicts: string[]
): Bot {
  const payload = cleanBotPayload(packageBot, targetBot.id, targetBot.name)
  const existing = targetBot as unknown as Record<string, unknown>
  const additions: Record<string, unknown> = {}
  for (const key of settingKeys(payload)) {
    if (Object.hasOwn(existing, key) && existing[key] !== undefined) {
      stats.config.skipped += 1
      addConflict(conflicts, `config:${key} (kept existing)`)
    } else {
      additions[key] = payload[key]
    }
  }
  const addedKeys = Object.keys(additions)
  if (addedKeys.length === 0) {
    return targetBot
  }
  const merged = BotSchema.safeParse({ ...existing, ...additions })
  if (!merged.success) {
    for (const key of addedKeys) {
      stats.config.skipped += 1
      addConflict(conflicts, `config:${key} (invalid value)`)
    }
    return targetBot
  }
  stats.config.added += addedKeys.length
  if (dryRun) {
    return merged.data
  }
  deps.store?.saveBot?.(merged.data)
  return merged.data
}

export type BotSyncApplyPayloadInput = {
  protocolVersion: BotSyncProtocolVersion
  dryRun: boolean
  payload: BotSyncPayload
}

/** Applies one synced bot package on this computer. Only missing rows, files and keys are added. */
export async function applyBotSyncPayload(
  deps: BotSyncTargetDeps,
  input: BotSyncApplyPayloadInput
): Promise<BotSyncPushResult> {
  const pkg = input.payload
  const dryRun = input.dryRun
  const store = deps.store
  const bots = store?.getBots?.() ?? []
  const existingTarget =
    bots.find((bot) => bot.id === pkg.target.botId && bot.hostId === LOCAL_EXECUTION_HOST_ID) ??
    null
  if (!existingTarget && !pkg.target.createIfMissing) {
    throw new BotSyncError(
      'target_bot_missing',
      'The target bot does not exist on the target computer.'
    )
  }
  if (!existingTarget && !store?.saveBot) {
    throw new BotSyncError('target_store_unavailable', 'This computer cannot store bots.')
  }
  const stats = emptyBotSyncStats()
  const conflicts: string[] = []
  applySkippedEntries(pkg.skipped, stats, conflicts)
  const now = (deps.now ?? Date.now)()
  const fs = deps.filesystem ?? localBotHomeFilesystem
  const botsRoot = deps.paths.botsRoot()
  const cleanPayload = cleanBotPayload(pkg.bot, pkg.target.botId, pkg.source.botName)
  let targetBot: Bot
  let created = false
  let homeDir: string
  if (existingTarget) {
    targetBot = existingTarget
    homeDir = botHomeFolder(targetBot, botsRoot)
  } else {
    created = true
    const name = cleanPayload.name as string
    const folder = dryRun
      ? botSlug(name, pkg.target.botId)
      : await reserveFolder(fs, botsRoot, name, pkg.target.botId)
    homeDir = botHomeFolder({ folder }, botsRoot)
    const folderWorkspaceId = dryRun
      ? 'pending'
      : ensureHomeWorkspace(
          store!,
          botsRoot,
          name,
          (cleanPayload.agent as Bot['agent']) ?? 'claude',
          homeDir
        )
    const mappedProjectId =
      pkg.scopes.projects && typeof cleanPayload.projectId === 'string'
        ? cleanPayload.projectId
        : undefined
    const createPayload = pkg.scopes.botConfig
      ? cleanPayload
      : {
          name,
          agent: cleanPayload.agent,
          ...(mappedProjectId ? { projectId: mappedProjectId } : {})
        }
    try {
      targetBot = buildNewBot(
        createPayload,
        pkg.target.botId,
        pkg.source.botName,
        folder,
        folderWorkspaceId,
        now
      )
      if (pkg.scopes.botConfig) {
        const keys = settingKeys(createPayload)
        stats.config.added += keys.length
      }
      if (pkg.scopes.botConfig) {
        await copyMissingFiles(deps, pkg.files, homeDir, dryRun, stats, conflicts, true)
      }
      if (!dryRun) {
        await writeBotHome(fs, homeDir, targetBot)
        store!.saveBot!(targetBot)
      }
    } catch (error) {
      if (!dryRun) {
        await fs.removeTree(homeDir).catch(() => undefined)
      }
      throw error
    }
  }
  if (existingTarget) {
    if (pkg.scopes.botConfig) {
      targetBot = mergeMissingConfig(deps, pkg.bot, targetBot, dryRun, stats, conflicts)
      await copyMissingFiles(deps, pkg.files, homeDir, dryRun, stats, conflicts)
    }
    if (pkg.scopes.conversations) {
      mergeSessions(
        deps.paths.agentSessionDbFile(),
        pkg.sessions,
        folderWorkspaceKey(targetBot.folderWorkspaceId),
        dryRun,
        stats,
        conflicts,
        { maxTotalItems: null }
      )
    }
    if (pkg.scopes.items) {
      mergeItems(
        deps.paths.botItemsFile(),
        { targetBotId: targetBot.id, items: pkg.items, dryRun },
        stats,
        conflicts
      )
    }
  } else if (!dryRun) {
    if (pkg.scopes.conversations) {
      mergeSessions(
        deps.paths.agentSessionDbFile(),
        pkg.sessions,
        folderWorkspaceKey(targetBot.folderWorkspaceId),
        dryRun,
        stats,
        conflicts,
        { maxTotalItems: null }
      )
    }
    if (pkg.scopes.items) {
      mergeItems(
        deps.paths.botItemsFile(),
        { targetBotId: targetBot.id, items: pkg.items, dryRun },
        stats,
        conflicts
      )
    }
  } else {
    if (pkg.scopes.conversations) {
      for (const session of pkg.sessions) {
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
      }
    }
    if (pkg.scopes.items) {
      for (const raw of pkg.items) {
        const payload = parseItemPayload(raw)
        if (!payload) {
          stats.items.skipped += 1
          addConflict(conflicts, 'item:invalid (skipped)')
          continue
        }
        stats.items.added += 1
      }
    }
  }
  return {
    protocolVersion: input.protocolVersion,
    dryRun,
    target: {
      botId: pkg.target.botId,
      botName: targetBot.name,
      created
    },
    stats,
    conflicts: conflicts.slice(0, BOT_SYNC_MAX_CONFLICTS)
  }
}

/** Legacy JSON push entry point kept so older peers can still push to this computer. */
export async function applyBotSyncPackage(
  deps: BotSyncTargetDeps,
  params: BotSyncPushParams
): Promise<BotSyncPushResult> {
  const pkg = params.package
  const payload: BotSyncPayload = {
    source: pkg.source,
    target: pkg.target,
    scopes: pkg.scopes,
    ...(pkg.bot === undefined ? {} : { bot: pkg.bot }),
    files: pkg.files.map((file) => ({
      relativePath: file.relativePath,
      data: Buffer.from(file.text, 'utf8')
    })),
    sessions: pkg.sessions,
    items: pkg.items,
    skipped: []
  }
  return applyBotSyncPayload(deps, {
    protocolVersion: params.protocolVersion,
    dryRun: params.dryRun,
    payload
  })
}

export async function receiveBotSyncPushChunk(
  deps: BotSyncTargetDeps,
  params: BotSyncPushChunkParams
): Promise<BotSyncPushChunkResult> {
  return receiveBotSyncJsonChunk({
    kind: 'push',
    params,
    apply: (payload) => {
      const parsed = BotSyncPushParams.safeParse(payload)
      if (!parsed.success || parsed.data.requestId !== params.requestId) {
        throw new BotSyncError('bot_sync_failed', 'The synced bot data was not valid.')
      }
      return applyBotSyncPackage(deps, parsed.data)
    }
  })
}
