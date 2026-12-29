import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { botsRootFolder } from '../bots/workspaces/bot-home'
import { botItemsStoreFile } from '../bots/items/bot-items-input'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'
import { readPairedBotRosters } from '../bots/hosts/paired-bot-rosters'
import {
  BOT_SYNC_PROTOCOL_VERSION,
  BOT_SYNC_PUSH_METHOD,
  BOT_SYNC_TIMEOUT_MS,
  BotSyncPushResultSchema,
  type BotSyncHost,
  type BotSyncHostsResult,
  type BotSyncPushParams,
  type BotSyncPushResult,
  type BotSyncRequest
} from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import { buildBotSyncPackage, type BotSyncPaths } from './bot-sync-source'
import {
  applyBotSyncPackage,
  type BotSyncTargetDeps,
  type BotSyncTargetPaths
} from './bot-sync-target'

type RuntimeLike = {
  store?: RuntimeStore | null
  parts?: {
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

function pathsFor(store: RuntimeStore | null): BotSyncPaths {
  return {
    botsRoot: () => botsRootFolder(),
    agentSessionDbFile: () => join(profileDirectoryOf(store), 'agent-session-domain.db'),
    botItemsFile: () => botItemsStoreFile(profileDirectoryOf(store))
  }
}

function runtimeStore(runtime: object): RuntimeStore | null {
  return (runtime as RuntimeLike).store ?? null
}

export function runtimeBotSyncTargetDeps(runtime: object): BotSyncTargetDeps {
  const store = runtimeStore(runtime)
  const paths: BotSyncTargetPaths = pathsFor(store)
  return { store, paths }
}

export function runtimeBotSyncSourcePaths(runtime: object): {
  store: RuntimeStore | null
  paths: BotSyncPaths
} {
  const store = runtimeStore(runtime)
  return { store, paths: pathsFor(store) }
}

/** Target-side wire handler: runs the append-only merge locally and returns its statistics. */
export async function applyRuntimeBotSyncPush(
  runtime: object,
  params: BotSyncPushParams
): Promise<BotSyncPushResult> {
  try {
    return await applyBotSyncPackage(runtimeBotSyncTargetDeps(runtime), params)
  } catch (error) {
    if (error instanceof BotSyncError) {
      throw new OrchestrationError(error.code, error.message, { effectsApplied: false })
    }
    throw error
  }
}

export type BotSyncOrchestrationClient = {
  listOrchestrationWorkerServers(): Promise<readonly { environmentId: string; name: string }[]>
  callOrchestrationWorkerServer(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: unknown,
    internal?: unknown
  ): Promise<unknown>
}

export type BotSyncSourceEnv = {
  store: RuntimeStore | null
  paths: BotSyncPaths
  orchestration: BotSyncOrchestrationClient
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

function isOfflineError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  if (/^(bot_sync_|target_|source_)/u.test(code)) {
    return false
  }
  return /offline|unreachable|timed? ?out|timeout|disconnect|not connected|not paired|unpaired|ECONNREFUSED|ECONNRESET|ENOTFOUND|EHOSTUNREACH|no route|pairing/u.test(
    `${code} ${message}`
  )
}

function propagateError(error: unknown): never {
  if (error instanceof BotSyncError) {
    throw error
  }
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : ''
  const message = error instanceof Error ? error.message : String(error)
  if (/^(bot_sync_|target_|source_)/u.test(code)) {
    throw new BotSyncError(code, message)
  }
  if (isOfflineError(error)) {
    throw new BotSyncError(
      'bot_sync_target_offline',
      'The target computer is offline or unreachable. Check its pairing and connection, then try again.'
    )
  }
  throw new BotSyncError(
    'bot_sync_failed',
    `The target computer could not complete the sync: ${message}`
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
  const pkg = await buildBotSyncPackage({ store: env.store, paths: env.paths }, request)
  const params: BotSyncPushParams = {
    protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
    requestId: randomUUID(),
    dryRun,
    package: pkg
  }
  let response: unknown
  try {
    response = await env.orchestration.callOrchestrationWorkerServer(
      request.environmentId,
      BOT_SYNC_PUSH_METHOD,
      params,
      BOT_SYNC_TIMEOUT_MS
    )
  } catch (error) {
    propagateError(error)
  }
  const parsed = BotSyncPushResultSchema.safeParse(response)
  if (!parsed.success) {
    throw new BotSyncError(
      'bot_sync_invalid_response',
      'The target computer returned an unexpected sync result.'
    )
  }
  return parsed.data
}

export function pushBotSync(
  runtime: object,
  request: BotSyncRequest,
  dryRun: boolean
): Promise<BotSyncPushResult> {
  return pushBotSyncFromEnv(runtimeBotSyncSourceEnv(runtime), request, dryRun)
}
