import {
  COMPUTER_SYNC_EXCHANGE_METHOD,
  COMPUTER_SYNC_EXCHANGE_TIMEOUT_MS,
  ComputerSyncExchangeResultSchema,
  type ComputerSyncKind
} from '../../shared/computer-sync/computer-sync-protocol'
import type { OrchestrationEnvironmentTransport } from '../runtime/orchestration/federation/environment-transport'
import { federationRelayRetryDelayMs } from '../runtime/orchestration/federation/relay/federation-relay-scheduler'
import type { ComputerSyncAdapter } from './sync-adapter'
import { applyPending, pendingApplyRecords } from './sync-apply'
import { applyExchangeResult, prepareExchangeRequest, recordPeerFailure } from './sync-exchange'
import type { ComputerSyncState } from './sync-state'

export type PeerRoundContext = {
  getState: () => ComputerSyncState | null
  exclusive: <T>(task: () => Promise<T>) => Promise<T>
  persist: () => Promise<void>
  adapters: () => Map<ComputerSyncKind, ComputerSyncAdapter>
  now: () => number
  log: (line: string) => void
  retryAt: Map<string, number>
}

async function recordFailure(
  context: PeerRoundContext,
  environmentId: string,
  name: string,
  error: unknown
): Promise<void> {
  const now = context.now()
  const message = error instanceof Error ? error.message : String(error)
  const failures = await context.exclusive(async () => {
    const state = context.getState()
    if (!state) {
      return 1
    }
    recordPeerFailure(state, environmentId, name, error, now)
    await context.persist()
    return state.peers[environmentId]?.failures ?? 1
  })
  context.retryAt.set(environmentId, now + federationRelayRetryDelayMs(failures))
  context.log(`${name}: ${message}`)
}

/** One paired-server round trip: send local changes, merge and apply the answer. */
export async function runPeerExchangeRound(
  context: PeerRoundContext,
  transport: OrchestrationEnvironmentTransport,
  environmentId: string,
  listedName: string
): Promise<void> {
  let server
  try {
    server = await transport.resolve(environmentId)
  } catch (error) {
    await recordFailure(context, environmentId, listedName, error)
    return
  }
  if (server.sharedHost === true) {
    return
  }
  const name = server.name || listedName

  const prepared = await context.exclusive(async () => {
    const state = context.getState()
    if (!state) {
      return null
    }
    const request = prepareExchangeRequest(state, environmentId, name, context.now())
    await context.persist()
    return request
  })
  if (!prepared) {
    return
  }

  let result
  try {
    const response = await transport.call(
      environmentId,
      COMPUTER_SYNC_EXCHANGE_METHOD,
      prepared.params,
      COMPUTER_SYNC_EXCHANGE_TIMEOUT_MS,
      undefined,
      server.pairingRevision
    )
    if (!response.ok) {
      throw new Error(response.error?.message ?? 'Sync exchange failed.')
    }
    result = ComputerSyncExchangeResultSchema.parse(response.result)
  } catch (error) {
    await recordFailure(context, environmentId, name, error)
    return
  }
  context.retryAt.delete(environmentId)
  await context.exclusive(async () => {
    const state = context.getState()
    if (!state) {
      return
    }
    const now = context.now()
    const merge = applyExchangeResult(state, environmentId, prepared, result, now)
    await context.persist()
    if (pendingApplyRecords(state).length > 0) {
      await applyPending(state, context.adapters(), now)
      await context.persist()
    }
    if (
      prepared.sentCount > 0 ||
      result.records.length > 0 ||
      merge.conflicts > 0 ||
      merge.rejected > 0
    ) {
      context.log(
        `${name}: sent ${prepared.sentCount}, received ${result.records.length}, conflicts ${merge.conflicts}, rejected ${merge.rejected}`
      )
    }
  })
}
