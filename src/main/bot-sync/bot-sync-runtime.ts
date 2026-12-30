import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { botsRootFolder } from '../bots/workspaces/bot-home'
import { botItemsStoreFile } from '../bots/items/bot-items-input'
import { knownHostInstallationId } from '../runtime/hosts/platform-probe/host-descriptor'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { readPairedBotRosters } from '../bots/hosts/paired-bot-rosters'
import {
  BOT_SYNC_MAX_CONFLICTS,
  BOT_SYNC_PROTOCOL_VERSION,
  BOT_SYNC_TARGET_INFO_METHOD,
  BOT_SYNC_TIMEOUT_MS,
  BotSyncProjectBeginParams,
  type BotSyncPackageBeginParams,
  type BotSyncPackageBeginResult,
  type BotSyncPackageChunkParams,
  type BotSyncPackageChunkResult,
  type BotSyncProjectBeginChunkParams,
  type BotSyncProjectBeginChunkResult,
  type BotSyncProjectChunkParams,
  type BotSyncPushChunkParams,
  type BotSyncPushChunkResult,
  BotSyncTargetInfoParams,
  BotSyncTargetInfoResultSchema,
  emptyBotSyncStats,
  type BotSyncHost,
  type BotSyncHostsResult,
  type BotSyncPushParams,
  type BotSyncPushResult,
  type BotSyncRequest,
  type BotSyncStats,
  type BotSyncTargetInfoResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import { sendBotSyncProjectBegin } from './bot-sync-chunked-upload'
import { sendBotSyncPackage } from './bot-sync-package-upload'
import { beginBotSyncPackage, receiveBotSyncPackageChunk } from './bot-sync-package-target'
import { collectBotSyncProjects, type BotSyncSourceProjectFile } from './bot-sync-projects'
import { syncProjectFiles } from './bot-sync-projects-upload'
import {
  beginBotSyncProjects,
  checkBotSyncProjectFiles,
  readBotSyncTargetInfo,
  receiveBotSyncProjectBeginChunk,
  receiveBotSyncProjectChunk,
  type BotSyncTargetProjectDeps
} from './bot-sync-projects-target'
import { buildBotSyncPackage, type BotSyncPaths } from './bot-sync-source'
import { callTarget, invalidResponse, type BotSyncSourceEnv } from './bot-sync-source-transport'
import { isRecord } from './bot-sync-target-shared'
import {
  applyBotSyncPackage,
  receiveBotSyncPushChunk,
  type BotSyncTargetDeps,
  type BotSyncTargetPaths
} from './bot-sync-target'

export type { BotSyncOrchestrationClient, BotSyncSourceEnv } from './bot-sync-source-transport'

type RuntimeLike = {
  store?: RuntimeStore | null
  parts?: {
    host?: { store?: RuntimeStore | null }
    orchestration?: {
      listOrchestrationWorkerServers?: () => Promise<
        readonly { environmentId: string; name: string }[]
      >
      callOrchestrationWorkerServer?: (
        selector: string,
        method: string,
        params: unknown,
        timeoutMs?: number,
        envelope?: unknown,
        internal?: unknown
      ) => Promise<unknown>
    }
  }
}

function profileDirectoryOf(store: RuntimeStore | null): string {
  return store?.getProfileStorageDirectory?.() ?? getProfileUserDataPath()
}

/** Journals, items, and the host identity live in the shared userData root, above per-profile folders. */
function userDataDirectoryOf(): string {
  return getProfileUserDataPath()
}

function pathsFor(): BotSyncPaths {
  return {
    botsRoot: () => botsRootFolder(),
    agentSessionDbFile: () => join(userDataDirectoryOf(), 'agent-session-domain.db'),
    botItemsFile: () => botItemsStoreFile(userDataDirectoryOf())
  }
}

function runtimeStore(runtime: object): RuntimeStore | null {
  const like = runtime as RuntimeLike
  return like.parts?.host?.store ?? like.store ?? null
}

export function runtimeBotSyncTargetDeps(runtime: object): BotSyncTargetDeps {
  const store = runtimeStore(runtime)
  const paths: BotSyncTargetPaths = pathsFor()
  return { store, paths }
}

export function runtimeBotSyncProjectDeps(runtime: object): BotSyncTargetProjectDeps {
  const store = runtimeStore(runtime)
  return {
    store,
    profileDirectory: () => profileDirectoryOf(store),
    userDataDirectory: () => userDataDirectoryOf()
  }
}

export function runtimeBotSyncSourcePaths(runtime: object): {
  store: RuntimeStore | null
  paths: BotSyncPaths
} {
  const store = runtimeStore(runtime)
  return { store, paths: pathsFor() }
}

async function runTargetCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof BotSyncError) {
      throw new OrchestrationError(error.code, error.message, { effectsApplied: false })
    }
    throw error
  }
}

/** Target-side wire handler: runs the append-only merge locally and returns its statistics. */
export async function applyRuntimeBotSyncPush(
  runtime: object,
  params: BotSyncPushParams
): Promise<BotSyncPushResult> {
  return runTargetCall(() => applyBotSyncPackage(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPushChunk(
  runtime: object,
  params: BotSyncPushChunkParams
): Promise<BotSyncPushChunkResult> {
  return runTargetCall(() => receiveBotSyncPushChunk(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPackageBegin(
  runtime: object,
  params: BotSyncPackageBeginParams
): Promise<BotSyncPackageBeginResult> {
  return runTargetCall(() => beginBotSyncPackage(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncPackageChunk(
  runtime: object,
  params: BotSyncPackageChunkParams
): Promise<BotSyncPackageChunkResult> {
  return runTargetCall(() => receiveBotSyncPackageChunk(runtimeBotSyncTargetDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectBegin(
  runtime: object,
  params: BotSyncProjectBeginParams
) {
  return runTargetCall(() => beginBotSyncProjects(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectBeginChunk(
  runtime: object,
  params: BotSyncProjectBeginChunkParams
): Promise<BotSyncProjectBeginChunkResult> {
  return runTargetCall(() =>
    receiveBotSyncProjectBeginChunk(runtimeBotSyncProjectDeps(runtime), params)
  )
}

export async function applyRuntimeBotSyncProjectFiles(
  runtime: object,
  params: Parameters<typeof checkBotSyncProjectFiles>[1]
) {
  return runTargetCall(() => checkBotSyncProjectFiles(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncProjectChunk(
  runtime: object,
  params: BotSyncProjectChunkParams
) {
  return runTargetCall(() => receiveBotSyncProjectChunk(runtimeBotSyncProjectDeps(runtime), params))
}

export async function applyRuntimeBotSyncTargetInfo(
  runtime: object,
  params: BotSyncTargetInfoParams
) {
  return runTargetCall(() => readBotSyncTargetInfo(runtimeBotSyncProjectDeps(runtime), params))
}

export function runtimeBotSyncSourceEnv(runtime: object): BotSyncSourceEnv {
  const { store, paths } = runtimeBotSyncSourcePaths(runtime)
  const orchestration = (runtime as RuntimeLike).parts?.orchestration
  if (
    !orchestration?.listOrchestrationWorkerServers ||
    !orchestration.callOrchestrationWorkerServer
  ) {
    throw new BotSyncError(
      'bot_sync_unavailable',
      'Cross-computer sync is unavailable in this runtime.'
    )
  }
  return {
    store,
    paths,
    orchestration: {
      listOrchestrationWorkerServers: () => orchestration.listOrchestrationWorkerServers!(),
      callOrchestrationWorkerServer: (selector, method, params, timeoutMs, envelope, internal) =>
        orchestration.callOrchestrationWorkerServer!(
          selector,
          method,
          params,
          timeoutMs,
          envelope,
          internal
        )
    }
  }
}

export async function listBotSyncHostsFromRuntime(runtime: object): Promise<BotSyncHostsResult> {
  const env = runtimeBotSyncSourceEnv(runtime)
  const rosters = await readPairedBotRosters(env.orchestration)
  const hosts: BotSyncHost[] = rosters.map((roster) => {
    if ('unreachable' in roster) {
      return {
        environmentId: roster.environmentId,
        name: roster.server.name,
        online: false,
        bots: []
      }
    }
    return {
      environmentId: roster.environmentId,
      name: roster.server.name,
      online: true,
      bots: roster.bots.map((bot) => ({
        id: bot.id,
        name: bot.name,
        agent: bot.agent,
        paused: bot.paused
      }))
    }
  })
  return { hosts }
}

function sourceKeyFor(): string {
  return knownHostInstallationId(userDataDirectoryOf()) ?? 'default'
}

export async function getBotSyncTargetInfoFromEnv(
  env: BotSyncSourceEnv,
  environmentId: string,
  sourceKey = sourceKeyFor()
): Promise<BotSyncTargetInfoResult> {
  const servers = await env.orchestration
    .listOrchestrationWorkerServers()
    .catch(() => [] as readonly { environmentId: string; name: string }[])
  if (!servers.some((server) => server.environmentId === environmentId)) {
    throw new BotSyncError(
      'bot_sync_target_unpaired',
      'That computer is not paired with this one. Pair both Orca computers, then try again.'
    )
  }
  const raw = await callTarget(
    env,
    environmentId,
    BOT_SYNC_TARGET_INFO_METHOD,
    BotSyncTargetInfoParams.parse({ protocolVersion: BOT_SYNC_PROTOCOL_VERSION, sourceKey }),
    BOT_SYNC_TIMEOUT_MS
  )
  const parsed = BotSyncTargetInfoResultSchema.safeParse(raw)
  if (!parsed.success) {
    invalidResponse()
  }
  return parsed.data
}

export function getBotSyncTargetInfo(
  runtime: object,
  environmentId: string
): Promise<BotSyncTargetInfoResult> {
  return getBotSyncTargetInfoFromEnv(
    runtimeBotSyncSourceEnv(runtime),
    environmentId,
    sourceKeyFor()
  )
}

/** Source-side push: builds the append-only package here and sends it over the paired transport. */
export async function pushBotSyncFromEnv(
  env: BotSyncSourceEnv,
  request: BotSyncRequest,
  dryRun: boolean
): Promise<BotSyncPushResult> {
  const servers = await env.orchestration
    .listOrchestrationWorkerServers()
    .catch(() => [] as readonly { environmentId: string; name: string }[])
  if (!servers.some((server) => server.environmentId === request.environmentId)) {
    throw new BotSyncError(
      'bot_sync_target_unpaired',
      'That computer is not paired with this one. Pair both Orca computers, then try again.'
    )
  }
  const sourceBot = env.store?.getBots?.().find((bot) => bot.id === request.sourceBotId) ?? null
  let pkg = await buildBotSyncPackage({ store: env.store, paths: env.paths }, request)
  const requestId = randomUUID()
  const sourceKey = sourceKeyFor()
  const projectStats = emptyBotSyncStats()
  const projectConflicts: string[] = []
  let projectRoot: string | undefined
  let projectFiles: BotSyncSourceProjectFile[] = []

  if (request.scopes.projects) {
    if (!sourceBot) {
      throw new BotSyncError('source_bot_missing', 'The source bot was not found on this computer.')
    }
    const manifest = await collectBotSyncProjects({ store: env.store }, sourceBot)
    projectFiles = manifest.files
    let targetDir = request.targetDir?.trim() ?? ''
    if (!targetDir) {
      const info = await getBotSyncTargetInfoFromEnv(env, request.environmentId, sourceKey)
      targetDir = (info.rememberedDir ?? info.defaultDir).trim()
    }
    if (!targetDir) {
      throw new BotSyncError(
        'bot_sync_target_dir_invalid',
        'Choose an absolute folder on the target computer.'
      )
    }
    const beginParams = BotSyncProjectBeginParams.parse({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      targetRoot: targetDir,
      dryRun,
      sourceKey,
      source: { botId: sourceBot.id, botName: sourceBot.name },
      target: { botId: pkg.target.botId, createIfMissing: pkg.target.createIfMissing },
      entries: manifest.entries
    })
    const beginParsedResult = await sendBotSyncProjectBegin(
      env,
      request.environmentId,
      requestId,
      beginParams
    )
    const begin = beginParsedResult
    projectRoot = begin.targetRoot
    projectStats.projects = begin.stats.projects
    projectStats.workspaces = begin.stats.workspaces
    projectStats.projectDirs = begin.stats.projectDirs
    projectConflicts.push(...begin.conflicts)
    if (sourceBot.projectId) {
      const mapped = begin.projectMappings.find(
        (mapping) => mapping.sourceProjectId === sourceBot.projectId
      )?.targetProjectId
      if (mapped && isRecord(pkg.bot)) {
        pkg = { ...pkg, bot: { ...pkg.bot, projectId: mapped } }
      }
    }
  }

  const botResult = await sendBotSyncPackage(env, request.environmentId, requestId, {
    dryRun,
    payload: pkg
  })

  if (request.scopes.projects && projectRoot !== undefined) {
    await syncProjectFiles(
      env,
      request,
      requestId,
      projectRoot,
      projectFiles,
      dryRun,
      projectStats,
      projectConflicts
    )
  }

  const stats: BotSyncStats = {
    ...botResult.stats,
    projects: projectStats.projects,
    workspaces: projectStats.workspaces,
    projectDirs: projectStats.projectDirs,
    projectFiles: projectStats.projectFiles,
    projectBytes: projectStats.projectBytes
  }
  const conflicts = [...projectConflicts, ...botResult.conflicts].slice(0, BOT_SYNC_MAX_CONFLICTS)
  return {
    ...botResult,
    stats,
    conflicts,
    ...(projectRoot ? { projectRoot } : {})
  }
}

export function pushBotSync(
  runtime: object,
  request: BotSyncRequest,
  dryRun: boolean
): Promise<BotSyncPushResult> {
  return pushBotSyncFromEnv(runtimeBotSyncSourceEnv(runtime), request, dryRun)
}
