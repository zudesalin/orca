import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import type { RpcContext } from '../../core'
import type { RpcCallerIdentity } from '../../callers/rpc-caller-identity'
import { ORCHESTRATION_WORKER_DOCK_METHODS } from './worker-dock-methods'
import { ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY } from '#shared/orchestration/orchestration-runtime-capabilities'
import { OrchestrationError } from '../../../orchestration/orchestration-error'

// The worker's own process is the only fake: fence and settle run on the real database, and each
// stop that got past the fence counts one kill.
const kills = vi.hoisted(() => vi.fn<(dispatchId: string) => void>())
// Holds a stop between its kill and its settle, so a second press arrives while it is in flight.
const processExit = vi.hoisted(() => ({ wait: (): Promise<void> => Promise.resolve() }))
// Stands in for the CLI send `Continue` reuses; records the call and answers the receipt it would.
const sendStub = vi.hoisted(() => {
  const calls: { params: unknown; ctx: unknown }[] = []
  let reply: (params: unknown, ctx: unknown) => Promise<unknown> = async () => ({})
  return {
    calls,
    setReply(next: typeof reply) {
      reply = next
    },
    reset() {
      calls.length = 0
      reply = async () => ({})
    },
    async run(params: unknown, ctx: unknown) {
      calls.push({ params, ctx })
      return await reply(params, ctx)
    }
  }
})
vi.mock('./messaging/send-methods', () => ({
  ORCHESTRATION_SEND_METHODS: [
    {
      name: 'orchestration.send',
      handler: (params: unknown, ctx: unknown) => sendStub.run(params, ctx)
    }
  ]
}))
vi.mock('./worker/stop/single-worker-stop', () => ({
  stopSingleWorker: async (
    runtime: { parts: { orchestration: { getOrchestrationDb: () => OrchestrationDb } } },
    dispatchId: string
  ) => {
    const db = runtime.parts.orchestration.getOrchestrationDb()
    const begun = db.workerStops.beginWorkerStop(dispatchId, 'epoch_1')
    if (begun.disposition !== 'stopping') {
      return { dispatchId, state: 'stopped', alreadySettled: true, processAction: 'none' }
    }
    kills(dispatchId)
    await processExit.wait()
    db.workerStops.settleWorkerStop(dispatchId)
    return {
      dispatchId,
      state: 'stopped',
      alreadySettled: false,
      processAction: 'closed_agent_terminal'
    }
  }
}))
vi.mock('./worker/release/worker-bound-terminal-close', () => ({
  closeStoppedWorkerTerminals: async () => {}
}))

const databases: OrchestrationDb[] = []
afterEach(() => {
  processExit.wait = () => Promise.resolve()
  sendStub.reset()
  for (const db of databases.splice(0)) {
    db.close()
  }
})

it('refuses stop or acknowledgment from the CLI, an agent, or a paired client that is not a person', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const callers: (RpcCallerIdentity | undefined)[] = [
    undefined,
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'paired-desktop' },
    { kind: 'paired-device', deviceId: 'paired-agent', agent: true }
  ]
  const params = {
    party: 'orca_session_id:11111111-1111-4111-8111-111111111111',
    dispatch: 'ctx_unknown',
    requestId: 'stop-request',
    settlements: [],
    acknowledged: true
  }
  for (const caller of callers) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only need the DB after the caller guard.
    const ctx = {
      runtime: {
        parts: { orchestration: { getOrchestrationDb: () => db } }
      },
      caller
    } as RpcContext
    for (const method of ORCHESTRATION_WORKER_DOCK_METHODS) {
      if (
        method.name === 'orchestration.workerDockStop' ||
        method.name === 'orchestration.workerDockAcknowledge' ||
        method.name === 'orchestration.workerDockContinue'
      ) {
        await expect(async () => method.handler(params, ctx)).rejects.toMatchObject({
          code: 'owner_required'
        })
      }
    }
  }
})

type OwnerParams = {
  party: string
  dispatch: string
  requestId: string
  settlements: { dispatchId: string; settlement: string }[]
  acknowledged: boolean
}

const ownerParams: OwnerParams = {
  party: 'orca_session_id:11111111-1111-4111-8111-111111111111',
  dispatch: 'ctx_unknown',
  requestId: 'stop-request',
  settlements: [],
  acknowledged: true
}

/** Runs a dock owner action as the given caller. */
async function ownerAction(
  name:
    | 'orchestration.workerDockAcknowledge'
    | 'orchestration.workerDockStop'
    | 'orchestration.workerDockContinue',
  ctx: RpcContext,
  params: OwnerParams = ownerParams
): Promise<unknown> {
  for (const method of ORCHESTRATION_WORKER_DOCK_METHODS) {
    if (method.name === 'orchestration.workerDockAcknowledge' && method.name === name) {
      return method.handler(params, ctx)
    }
    if (method.name === 'orchestration.workerDockStop' && method.name === name) {
      return method.handler(params, ctx)
    }
    if (method.name === 'orchestration.workerDockContinue' && method.name === name) {
      return method.handler(params, ctx)
    }
  }
  throw new Error(name)
}

function ownerContext(db: OrchestrationDb, ctx: Partial<RpcContext>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers only need the DB after the caller guard.
  return {
    runtime: {
      parts: { orchestration: { getOrchestrationDb: () => db } }
    },
    ...ctx
  } as RpcContext
}

it('lets a person on a paired window or phone Clear and Stop from the dock', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const people: Partial<RpcContext>[] = [
    {
      caller: { kind: 'paired-device', deviceId: 'paired-desktop' },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    },
    {
      caller: { kind: 'paired-device', deviceId: 'paired-phone' },
      clientKind: 'mobile'
    }
  ]
  for (const person of people) {
    const ctx = ownerContext(db, person)
    await expect(ownerAction('orchestration.workerDockAcknowledge', ctx)).resolves.toEqual({
      acknowledged: true
    })
    // Past the owner check: the unknown worker is what refuses it.
    await expect(ownerAction('orchestration.workerDockStop', ctx)).rejects.toMatchObject({
      code: 'dispatch_not_found'
    })
  }
})

it("refuses an agent's or a paired Orca's call even when it says it is a person's window", async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const agents: Partial<RpcContext>[] = [
    {
      caller: { kind: 'paired-device', deviceId: 'paired-agent', agent: true },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY]
    },
    {
      caller: { kind: 'paired-device', deviceId: 'paired-orca' },
      clientCapabilities: [ORCHESTRATION_PERSON_APPROVALS_CLIENT_CAPABILITY],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its presence is read.
      orchestrationCaller: {} as RpcContext['orchestrationCaller']
    }
  ]
  for (const agent of agents) {
    const ctx = ownerContext(db, agent)
    for (const name of [
      'orchestration.workerDockAcknowledge',
      'orchestration.workerDockStop',
      'orchestration.workerDockContinue'
    ] as const) {
      await expect(ownerAction(name, ctx)).rejects.toMatchObject({
        code: 'owner_required'
      })
    }
  }
})

it('stops a worker once for a double-clicked and then retried dock Stop', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const task = db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Verify journal writes' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare(
      "UPDATE dispatch_contexts SET creator_orca_session_id = '11111111-1111-4111-8111-111111111111' WHERE id = ?"
    )
    .run(dispatch.id)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatch.id)
  const ctx = ownerContext(db, {
    caller: { kind: 'paired-device', deviceId: 'paired-phone' },
    clientKind: 'mobile'
  })
  const press = (requestId: string) =>
    ownerAction('orchestration.workerDockStop', ctx, {
      ...ownerParams,
      dispatch: dispatch.id,
      requestId
    })

  let exit!: () => void
  processExit.wait = () => new Promise<void>((resolve) => (exit = resolve))
  const presses = Promise.all([press('click-1'), press('click-2')])
  await vi.waitFor(() => expect(kills).toHaveBeenCalled())
  exit()
  const [first, second] = await presses
  const retried = await press('click-1')

  expect(kills).toHaveBeenCalledTimes(1)
  expect(first).toMatchObject({ state: 'stopped', alreadySettled: false })
  expect(second).toBe(first)
  expect(retried).toMatchObject({ state: 'stopped', alreadySettled: true })
  expect(db.workerDispatches.getWorkerDispatch(dispatch.id)?.state).toBe('stopped')
})

const SESSION = '11111111-1111-4111-8111-111111111111'

function newWorkerDispatch(db: OrchestrationDb, creator: string): string {
  const task = db.tasks.createTask({
    runId: 'run_legacy_local',
    spec: 'Continue the interrupted task'
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: { agent: 'codex' }
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(creator, dispatch.id)
  return dispatch.id
}

function failWorker(db: OrchestrationDb, dispatchId: string): string {
  db.db
    .prepare(
      "UPDATE worker_dispatches SET state = 'failed', last_error = 'boom' WHERE dispatch_id = ?"
    )
    .run(dispatchId)
  const settlement = db.db
    .prepare('SELECT settlement FROM worker_dock_facts WHERE dispatch_id = ?')
    .get(dispatchId)?.settlement
  if (typeof settlement !== 'string') {
    throw new Error('expected a settled failed worker')
  }
  return settlement
}

function failureAcknowledged(db: OrchestrationDb, dispatchId: string, settlement: string): boolean {
  return Boolean(
    db.db
      .prepare(
        'SELECT 1 FROM worker_dock_acknowledgments WHERE source = ? AND dispatch_id = ? AND settlement = ?'
      )
      .get(SESSION, dispatchId, settlement)
  )
}

function continuePress(ctx: RpcContext, dispatchId: string, requestId: string) {
  return ownerAction('orchestration.workerDockContinue', ctx, {
    ...ownerParams,
    dispatch: dispatchId,
    requestId
  })
}

it('continues a failed worker once for a double-clicked dock Continue and clears its failure', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const dispatchId = newWorkerDispatch(db, SESSION)
  const settlement = failWorker(db, dispatchId)
  const ctx = ownerContext(db, { caller: { kind: 'desktop' } })

  let release!: (value: unknown) => void
  sendStub.setReply(
    () =>
      new Promise((resolve) => {
        release = resolve
      })
  )
  const presses = Promise.all([
    continuePress(ctx, dispatchId, 'continue-1'),
    continuePress(ctx, dispatchId, 'continue-2')
  ])
  await vi.waitFor(() => expect(sendStub.calls).toHaveLength(1))
  release({ dispatchId: 'ctx_follow_up', delivery: 'reopened', followUpOf: dispatchId })
  const [first, second] = await presses

  expect(first).toEqual({
    continued: true,
    dispatchId,
    outcome: 'started',
    delivery: 'reopened',
    followUpOf: dispatchId,
    followUpDispatchId: 'ctx_follow_up'
  })
  expect(second).toBe(first)
  expect(sendStub.calls).toHaveLength(1)
  expect(sendStub.calls[0]?.params).toMatchObject({
    to: `dispatch:${dispatchId}`,
    type: 'status',
    subject: 'Continue',
    body: 'Continue the interrupted task.'
  })
  expect(sendStub.calls[0]?.ctx).toMatchObject({
    orchestrationCaller: { address: `orca_session_id:${SESSION}`, sessionId: SESSION },
    orchestrationCompatibilityEvidence: { agentSessionId: SESSION }
  })
  expect(failureAcknowledged(db, dispatchId, settlement)).toBe(true)
})

it('sends Continue to a live worker whose chat exited without clearing a failure', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const dispatchId = newWorkerDispatch(db, SESSION)
  db.db
    .prepare("UPDATE worker_dispatches SET state = 'ready' WHERE dispatch_id = ?")
    .run(dispatchId)
  const ctx = ownerContext(db, { caller: { kind: 'desktop' } })
  sendStub.setReply(async () => ({ message: { id: 'msg_1', to: `dispatch:${dispatchId}` } }))

  await expect(continuePress(ctx, dispatchId, 'continue-live')).resolves.toEqual({
    continued: true,
    dispatchId,
    outcome: 'sent'
  })
  expect(sendStub.calls).toHaveLength(1)
})

it('refuses Continue for a starting or foreign worker and keeps a failure when the follow-up cannot start', async () => {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const starting = newWorkerDispatch(db, SESSION)
  const foreign = newWorkerDispatch(db, '11111111-1111-4111-8111-111111111111-other')
  const ctx = ownerContext(db, { caller: { kind: 'desktop' } })

  await expect(continuePress(ctx, starting, 'continue-starting')).rejects.toMatchObject({
    code: 'worker_not_continuable'
  })
  await expect(continuePress(ctx, foreign, 'continue-foreign')).rejects.toMatchObject({
    code: 'dispatch_not_found'
  })
  expect(sendStub.calls).toHaveLength(0)

  const dispatchId = newWorkerDispatch(db, SESSION)
  const settlement = failWorker(db, dispatchId)
  sendStub.setReply(async () => {
    throw new OrchestrationError(
      'worker_not_restartable',
      'Dispatch has no worker Orca started that it can continue.'
    )
  })
  await expect(continuePress(ctx, dispatchId, 'continue-refused')).rejects.toMatchObject({
    code: 'worker_not_restartable'
  })
  expect(failureAcknowledged(db, dispatchId, settlement)).toBe(false)

  sendStub.setReply(async () => ({
    dispatchId: 'ctx_follow_up',
    delivery: 'started_fresh',
    followUpOf: dispatchId
  }))
  await expect(continuePress(ctx, dispatchId, 'continue-retry')).resolves.toMatchObject({
    continued: true,
    outcome: 'started',
    delivery: 'started_fresh'
  })
  expect(sendStub.calls).toHaveLength(2)
  expect(failureAcknowledged(db, dispatchId, settlement)).toBe(true)
})
