import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { BOT_SYNC_TIMEOUT_MS } from '../../shared/computer-sync/bot-sync-protocol'
import { BotSyncError } from './bot-sync-error'
import type { BotSyncPaths } from './bot-sync-source'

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

export function isOfflineError(error: unknown): boolean {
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

export function propagateError(error: unknown): never {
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
  if (
    code === 'method_not_found' ||
    code === 'orchestration_migration_required' ||
    code === 'capability_unsupported' ||
    code === 'unsupported_method'
  ) {
    throw new BotSyncError(
      'bot_sync_target_unsupported',
      'The target computer does not support this sync protocol. Update Orca on both computers, then try again.'
    )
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

export async function callTarget(
  env: BotSyncSourceEnv,
  environmentId: string,
  method: string,
  params: unknown,
  timeoutMs: number = BOT_SYNC_TIMEOUT_MS
): Promise<unknown> {
  try {
    return await env.orchestration.callOrchestrationWorkerServer(
      environmentId,
      method,
      params,
      timeoutMs
    )
  } catch (error) {
    propagateError(error)
  }
}

export function invalidResponse(): never {
  throw new BotSyncError(
    'bot_sync_invalid_response',
    'The target computer returned an unexpected sync result.'
  )
}
