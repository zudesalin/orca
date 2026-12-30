import { randomUUID } from 'node:crypto'
import {
  getPublishedHostDescriptor,
  knownHostInstallationId,
  readExistingHostInstallationId
} from '../runtime/hosts/platform-probe/host-descriptor'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { readPairedBotRosters } from '../bots/hosts/paired-bot-rosters'
import {
  BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY,
  BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY
} from '../../shared/bot-runtime-capabilities'
import {
  BOT_SYNC_MAX_CONFLICTS,
  BOT_SYNC_PROTOCOL_VERSION,
  BOT_SYNC_TARGET_INFO_METHOD,
  BOT_SYNC_TIMEOUT_MS,
  BotSyncProjectBeginParams,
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
import { sendBotSyncProjectBegin, sendBotSyncPush } from './bot-sync-chunked-upload'
import { sendBotSyncPackage } from './bot-sync-package-upload'
import type { BotSyncPayload } from './bot-sync-package-file'
import { collectBotSyncProjects, type BotSyncSourceProjectFile } from './bot-sync-projects'
import { syncProjectFiles } from './bot-sync-projects-upload'
import { buildBotSyncPackage } from './bot-sync-source'
import { callTarget, invalidResponse, type BotSyncSourceEnv } from './bot-sync-source-transport'
import { isRecord } from './bot-sync-target-shared'
import {
  botSyncUserDataDirectory,
  runtimeBotSyncLocalTarget,
  runtimeBotSyncSourcePaths
} from './bot-sync-runtime-target'

export type { BotSyncOrchestrationClient, BotSyncSourceEnv } from './bot-sync-source-transport'
export {
  applyRuntimeBotSyncPackageBegin,
  applyRuntimeBotSyncPackageChunk,
  applyRuntimeBotSyncProjectBegin,
  applyRuntimeBotSyncProjectBeginChunk,
  applyRuntimeBotSyncProjectChunk,
  applyRuntimeBotSyncProjectFiles,
  applyRuntimeBotSyncPush,
  applyRuntimeBotSyncPushChunk,
  applyRuntimeBotSyncTargetInfo,
  runtimeBotSyncProjectDeps,
  runtimeBotSyncSourcePaths,
  runtimeBotSyncTargetDeps
} from './bot-sync-runtime-target'

type RuntimeLike = {
  store?: RuntimeStore | null
  parts?: {
    host?: { store?: RuntimeStore | null; getRuntimeId?: () => string }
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

export function runtimeBotSyncSourceEnv(runtime: object): BotSyncSourceEnv {
  const { store, paths } = runtimeBotSyncSourcePaths(runtime)
  const parts = (runtime as RuntimeLike).parts
  const orchestration = parts?.orchestration
  if (
    !orchestration?.listOrchestrationWorkerServers ||
    !orchestration.callOrchestrationWorkerServer
  ) {
    throw new BotSyncError(
      'bot_sync_unavailable',
      'Cross-computer sync is unavailable in this runtime.'
    )
  }
  const localRuntimeId = parts?.host?.getRuntimeId?.()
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
    },
    localTarget: runtimeBotSyncLocalTarget(runtime),
    ...(localRuntimeId ? { localRuntimeId } : {})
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
  return knownHostInstallationId(botSyncUserDataDirectory()) ?? 'default'
}

const LOCAL_TARGET_CAPABILITIES = [
  BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY,
  BOTS_SYNC_CHUNKED_RUNTIME_CAPABILITY
] as const

function readTargetCapabilities(status: Record<string, unknown>): string[] {
  if (!Array.isArray(status.capabilities)) {
    return []
  }
  return status.capabilities.filter((entry): entry is string => typeof entry === 'string')
}

/** Reads the target build and routes a paired target that is this same installation in-process. */
async function negotiateTargetEnv(
  env: BotSyncSourceEnv,
  environmentId: string
): Promise<BotSyncSourceEnv> {
  const raw = await callTarget(env, environmentId, 'status.get', {}, BOT_SYNC_TIMEOUT_MS)
  const status = isRecord(raw) ? raw : {}
  env.targetVersion =
    typeof status.appVersion === 'string' && status.appVersion.trim().length > 0
      ? status.appVersion
      : undefined
  env.targetCapabilities = readTargetCapabilities(status)
  const descriptor = isRecord(status.hostDescriptor) ? status.hostDescriptor : null
  const targetInstallationId =
    descriptor && typeof descriptor.installationId === 'string'
      ? descriptor.installationId
      : undefined
  const targetRuntimeId = typeof status.runtimeId === 'string' ? status.runtimeId : undefined
  const local = env.localTarget
  if (!local) {
    return env
  }
  const ownInstallationId =
    (env.localRuntimeId
      ? getPublishedHostDescriptor(env.localRuntimeId)?.installationId
      : undefined) ?? (await readExistingHostInstallationId(botSyncUserDataDirectory()))
  const sameInstallation =
    targetInstallationId !== undefined &&
    ownInstallationId !== undefined &&
    targetInstallationId === ownInstallationId
  const sameRuntime =
    env.localRuntimeId !== undefined &&
    targetRuntimeId !== undefined &&
    env.localRuntimeId === targetRuntimeId
  if (!sameInstallation && !sameRuntime) {
    return env
  }
  return {
    ...env,
    orchestration: {
      listOrchestrationWorkerServers: env.orchestration.listOrchestrationWorkerServers,
      callOrchestrationWorkerServer: (_selector, method, params) => local.call(method, params)
    },
    targetCapabilities: LOCAL_TARGET_CAPABILITIES
  }
}

export async function getBotSyncTargetInfoFromEnv(
  env: BotSyncSourceEnv,
  environmentId: string,
  sourceKey = sourceKeyFor()
): Promise<BotSyncTargetInfoResult> {
  return await readBotSyncTargetInfoFromEnv(
    await negotiateTargetEnv(env, environmentId),
    environmentId,
    sourceKey
  )
}

async function readBotSyncTargetInfoFromEnv(
  env: BotSyncSourceEnv,
  environmentId: string,
  sourceKey: string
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

function legacyBotSyncPushParams(
  payload: BotSyncPayload,
  dryRun: boolean,
  requestId: string
): BotSyncPushParams {
  return {
    protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
    requestId,
    dryRun,
    package: {
      source: payload.source,
      target: payload.target,
      scopes: payload.scopes,
      ...(payload.bot === undefined ? {} : { bot: payload.bot }),
      files: payload.files.map((file) => ({
        relativePath: file.relativePath,
        text: file.data.toString('utf8')
      })),
      sessions: payload.sessions,
      items: payload.items
    }
  }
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
  const targetEnv = await negotiateTargetEnv(env, request.environmentId)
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
      const info = await readBotSyncTargetInfoFromEnv(targetEnv, request.environmentId, sourceKey)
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
      targetEnv,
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

  const supportsPackage =
    targetEnv.targetCapabilities?.includes(BOTS_SYNC_PACKAGE_RUNTIME_CAPABILITY) ?? false
  const botResult = supportsPackage
    ? await sendBotSyncPackage(targetEnv, request.environmentId, requestId, {
        dryRun,
        payload: pkg
      })
    : await sendBotSyncPush(
        targetEnv,
        request.environmentId,
        requestId,
        legacyBotSyncPushParams(pkg, dryRun, requestId)
      )

  if (request.scopes.projects && projectRoot !== undefined) {
    await syncProjectFiles(
      targetEnv,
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
