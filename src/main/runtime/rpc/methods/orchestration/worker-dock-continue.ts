import {
  isOrcaSessionId,
  parseOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { RpcContext } from '../../core'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import {
  acknowledgeWorkerDock,
  workerDockSession
} from '../../../orchestration/dock/worker-dock-read'
import { resolveOrcaSessionParty } from '../../../orchestration/addressing/orchestration-party'
import type { OrchestrationSessionCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { readStructuredAgentSessionRecord } from '../../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { ORCHESTRATION_SEND_METHODS } from './messaging/send-methods'
import { SendParams } from './messaging/send-params'

export type WorkerDockContinueResult = {
  continued: true
  dispatchId: string
  outcome: 'started' | 'sent'
  delivery?: 'follow_up' | 'reopened' | 'started_fresh'
  followUpOf?: string
  followUpDispatchId?: string
}

const CONTINUE_MESSAGE = {
  type: 'status' as const,
  subject: 'Continue',
  body: 'Continue the interrupted task.'
}

const SETTLED_STATES = new Set(['failed', 'stopped', 'abandoned'])

type DockFact = { source: string | null; state: string; settlement: string | null }

const inFlight = new WeakMap<OrcaRuntimeService, Map<string, Promise<WorkerDockContinueResult>>>()

/** Continues one of this chat's failed or unexpectedly stopped workers: a settled worker gets a
 *  follow-up on its own conversation, an open exited chat gets the same Continue mail the CLI sends. */
export function continueWorkerFromDock(
  args: { party: string; dispatchId: string; requestId?: string },
  ctx: RpcContext
): Promise<WorkerDockContinueResult> {
  const { runtime } = ctx
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const source = workerDockSession(args.party)
  const { dispatchId } = args
  if (db.federatedDispatches.getFederatedDispatch(dispatchId)) {
    throw new OrchestrationError(
      'remote_owner_actions_unsupported',
      'Continue, stop or clear this from the computer it runs on.'
    )
  }
  const fact = db.db
    .prepare('SELECT source, state, settlement FROM worker_dock_facts WHERE dispatch_id = ?')
    .get(dispatchId) as DockFact | undefined
  if (!fact || fact.source !== source) {
    throw new OrchestrationError(
      'dispatch_not_found',
      'This worker is not part of this source session.'
    )
  }
  const continuable = SETTLED_STATES.has(fact.state) || (fact.state === 'ready' && !fact.settlement)
  if (!continuable || !db.workerDispatches.getWorkerDispatch(dispatchId)) {
    throw new OrchestrationError(
      'worker_not_continuable',
      `Dispatch ${dispatchId} is ${fact.state}, so there is nothing to continue. No effects were applied.`,
      { effectsApplied: false }
    )
  }
  return dedupeContinue(runtime, dispatchId, () =>
    runContinue(ctx, {
      party: args.party,
      source,
      dispatchId,
      settlement: SETTLED_STATES.has(fact.state) ? fact.settlement : null
    })
  )
}

function dedupeContinue(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  run: () => Promise<WorkerDockContinueResult>
): Promise<WorkerDockContinueResult> {
  let byDispatch = inFlight.get(runtime)
  if (!byDispatch) {
    byDispatch = new Map()
    inFlight.set(runtime, byDispatch)
  }
  const existing = byDispatch.get(dispatchId)
  if (existing) {
    return existing
  }
  const pending = run().finally(() => {
    if (byDispatch?.get(dispatchId) === pending) {
      byDispatch.delete(dispatchId)
    }
  })
  byDispatch.set(dispatchId, pending)
  return pending
}

async function runContinue(
  ctx: RpcContext,
  args: { party: string; source: string; dispatchId: string; settlement: string | null }
): Promise<WorkerDockContinueResult> {
  const { dispatchId, settlement } = args
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const sessionId = dockSourceSessionId(args.source)
  const caller = dockSourceCaller(db, sessionId, dispatchId)
  const send = ORCHESTRATION_SEND_METHODS.find((method) => method.name === 'orchestration.send')
  if (!send) {
    throw new Error('orchestration.send is not registered')
  }
  const params = SendParams.parse({
    to: `dispatch:${dispatchId}`,
    from: caller.address,
    ...CONTINUE_MESSAGE
  })
  const receipt = await send.handler(params, {
    ...ctx,
    orchestrationCaller: caller,
    orchestrationCompatibilityEvidence: { agentSessionId: sessionId },
    orchestrationCompatibilityCallerAuthority: undefined
  })
  if ('expired' in receipt) {
    throw new OrchestrationError('unsent', 'The worker could not be continued after all.', {
      effectsApplied: false
    })
  }
  // Continuing a failure retires its failed row; the follow-up dispatch takes its place in the dock.
  if (settlement) {
    acknowledgeWorkerDock(db, {
      party: args.party,
      settlements: [{ dispatchId, settlement }],
      acknowledged: true
    })
  }
  if ('followUpOf' in receipt) {
    return {
      continued: true,
      dispatchId,
      outcome: 'started',
      delivery: receipt.delivery,
      followUpOf: receipt.followUpOf,
      ...(typeof receipt.dispatchId === 'string' ? { followUpDispatchId: receipt.dispatchId } : {})
    }
  }
  return { continued: true, dispatchId, outcome: 'sent' }
}

function dockSourceSessionId(source: string): OrcaSessionId {
  const sessionId = parseOrcaSessionAddress(source) ?? (isOrcaSessionId(source) ? source : null)
  if (!sessionId) {
    throw new OrchestrationError('invalid_argument', 'A worker dock needs a source session.')
  }
  return sessionId
}

function dockSourceCaller(
  db: OrchestrationDb,
  sessionId: OrcaSessionId,
  dispatchId: string
): OrchestrationSessionCaller {
  const record = readStructuredAgentSessionRecord(sessionId)
  const workspaceId =
    record?.location.workspaceId ??
    (db.workerDispatches.getWorkerDispatch(dispatchId)?.worktree_id || '')
  return {
    ...resolveOrcaSessionParty(sessionId, db),
    sessionId,
    workspaceId
  }
}
