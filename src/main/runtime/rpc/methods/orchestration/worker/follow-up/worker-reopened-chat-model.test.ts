import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { formatOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeTestBot } from '../../../../../../../shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import { planWorkerFollowUp, startWorkerFollowUp } from '../../messaging/worker-follow-up'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'

const BOT_HOME_SESSION = testOrcaSessionId('6b2d4f1a-8c3e-4a57-9d0f-2a1b3c4d5e6f')
const BOT_HOME_FOLDER = 'home-orca'
const BOT_HOME_WORKSPACE = folderWorkspaceKey(BOT_HOME_FOLDER)
const REOPENED_WORKER_SESSION = testOrcaSessionId('c4e8d2a1-7b6f-4c39-a5e0-9f1b2c3d4e5f')

type ReopenedChatLaunchInput = {
  provider: string
  options: Readonly<Record<string, string>>
}

function createBotReopenedFollowUpFixture(options?: {
  applyLaunchOptions?: (
    sessionIds: readonly string[],
    input: ReopenedChatLaunchInput
  ) => Promise<void>
}) {
  const { db, runtime } = createWorkerReleaseFixture()
  const records = new Map<string, ReturnType<typeof agentSessionRecordFixture>>()
  const homeBase = agentSessionRecordFixture(
    agentSessionLeaseFixture({
      sessionId: BOT_HOME_SESSION,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null
    })
  )
  records.set(BOT_HOME_SESSION, {
    ...homeBase,
    provider: 'grok',
    location: { ...homeBase.location, workspaceId: BOT_HOME_WORKSPACE, workspaceKind: 'folder' },
    permissionMode: 'full-access',
    options: { model: 'magpie/muse/muse-uncensored', effort: 'high' }
  })
  const workerBase = agentSessionRecordFixture(
    agentSessionLeaseFixture({
      sessionId: REOPENED_WORKER_SESSION,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null
    })
  )
  records.set(REOPENED_WORKER_SESSION, {
    ...workerBase,
    provider: 'grok',
    location: { ...workerBase.location, workspaceId: 'repo::worktree' },
    options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'max' }
  })
  const applyLaunchOptionsBatch = vi.fn(
    options?.applyLaunchOptions ??
      (async (sessionIds: readonly string[], input: ReopenedChatLaunchInput) => {
        for (const sessionId of sessionIds) {
          const record = records.get(sessionId)
          if (!record || record.provider !== input.provider) {
            continue
          }
          const next: Record<string, string> = { ...record.options }
          for (const key of ['model', 'effort'] as const) {
            const value = input.options[key]
            if (value === undefined) {
              delete next[key]
            } else {
              next[key] = value
            }
          }
          records.set(sessionId, { ...record, options: next })
        }
      })
  )
  const visible = new Set<string>()
  const host = {
    tabs: { isSessionTabVisible: (id: string) => visible.has(id) },
    send: async (_caller: unknown, request: { envelope: { clientOperationId: string } }) => ({
      ok: true,
      replayed: false,
      fence: 7,
      cursor: { epoch: 'test', sequence: 1 },
      value: {
        clientMessageId: request.envelope.clientOperationId,
        queued: { messageId: request.envelope.clientOperationId, position: 1, state: 'waiting' }
      }
    }),
    mutations: { applyLaunchOptionsBatch },
    captureAgentStartDestination: () => null,
    publishBackgroundTasks: () => {},
    reads: {
      revealSession: async (sessionId: string) => ({
        sessionId,
        workspaceId: records.get(sessionId)?.location.workspaceId ?? 'repo::worktree',
        agent: records.get(sessionId)?.provider ?? 'grok',
        readable: true
      }),
      childLaunchPermissionMode: () => undefined
    },
    deps: {
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => records.get(id) ?? null,
        getConversation: (id: string) => {
          const record = records.get(id)
          return record ? agentSessionConversationView(record) : null
        },
        listConversations: () =>
          [...records.values()].map((record) => agentSessionConversationView(record))
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the host reads and mutation worker follow-up uses.
  setStructuredAgentSessionHost(host as never)
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatProviders: { grok: true },
      nativeChatPermissionMode: 'full-access',
      agentLaunchChoices: { grok: { model: 'grok-4.7', options: { effort: 'low' } } }
    })
  } as never)
  vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(true)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([
    makeTestBot({
      id: 'orca',
      name: 'Orca',
      folderWorkspaceId: BOT_HOME_FOLDER,
      agent: 'grok',
      chatSessionId: BOT_HOME_SESSION
    })
  ])
  vi.spyOn(runtime.parts.bots.botWork, 'turnOf').mockResolvedValue(null)
  vi.spyOn(runtime.parts.bots.botWork, 'started').mockResolvedValue()
  vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: true
  })
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
  vi.spyOn(runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
    async (input) => {
      visible.add(input.sessionId)
    }
  )
  const caller: OrchestrationSessionCaller = {
    address: formatOrcaSessionAddress(BOT_HOME_SESSION),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: BOT_HOME_SESSION,
    sessionId: BOT_HOME_SESSION,
    workspaceId: BOT_HOME_WORKSPACE
  }
  const structuredWorkerHandle = mintStructuredWorkerHandle()
  const run = db.runs.createRun({
    objective: 'Bot follow-up test Run',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: BOT_HOME_SESSION
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    taskSpec: 'Earlier structured work',
    taskRunId: run.id,
    creator: { kind: 'session', orcaSessionId: BOT_HOME_SESSION },
    maxDepth: 3,
    startOptions: {
      agent: 'grok',
      launch: {
        requested: {
          agent: 'grok',
          model: 'magpie/newapi/deepseek-v4.1-flash',
          effort: 'max'
        },
        effective: {
          agent: 'grok',
          model: 'magpie/newapi/deepseek-v4.1-flash',
          effort: 'max'
        }
      }
    },
    runtimeEpoch: runtime.parts.host.getRuntimeId()
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: structuredWorkerHandle,
    paneKey: mintStructuredWorkerPaneKey(REOPENED_WORKER_SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(REOPENED_WORKER_SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'repo::worktree',
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.workerDispatches.failWorkerStart(dispatch.id, 'dispatch_input', 'Prior attempt ended')

  async function sendFollowUp(): Promise<unknown> {
    const plan = planWorkerFollowUp(db, dispatch.id, 'dispatch')
    if (plan?.kind !== 'start') {
      throw new Error('expected the bot Home Chat follow-up to start a worker')
    }
    const outcome = await startWorkerFollowUp({
      ctx: { runtime, orchestrationCaller: caller },
      db,
      plan,
      from: caller.address,
      message: { subject: 'Follow-up', body: 'Continue structured work' }
    })
    if (outcome.kind !== 'started') {
      throw new Error(`expected a started follow-up, got ${outcome.kind}`)
    }
    return outcome.receipt
  }

  return { db, runtime, records, dispatchId: dispatch.id, sendFollowUp }
}

describe('worker follow-up reuses the initiating chat model', () => {
  let activeDb: ReturnType<typeof createBotReopenedFollowUpFixture>['db'] | null = null

  afterEach(() => {
    activeDb?.close()
    activeDb = null
    vi.restoreAllMocks()
  })

  it('applies the bot Home Chat model and effort to a reopened structured worker chat', async () => {
    const fixture = createBotReopenedFollowUpFixture()
    activeDb = fixture.db
    try {
      const receipt = await fixture.sendFollowUp()
      expect(receipt).toMatchObject({
        state: 'ready',
        delivery: 'reopened',
        followUpOf: fixture.dispatchId,
        launch: {
          requested: {
            agent: 'grok',
            model: 'magpie/muse/muse-uncensored',
            effort: 'high'
          },
          effective: {
            agent: 'grok',
            model: 'magpie/muse/muse-uncensored',
            effort: 'high'
          }
        }
      })
      expect(receipt).not.toHaveProperty('warning')
      expect(fixture.records.get(REOPENED_WORKER_SESSION)?.options).toEqual({
        model: 'magpie/muse/muse-uncensored',
        effort: 'high'
      })
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })

  it('warns and keeps the reopened chat options when the initiating chat selection cannot be applied', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const fixture = createBotReopenedFollowUpFixture({
      applyLaunchOptions: async () => {}
    })
    activeDb = fixture.db
    try {
      const receipt = await fixture.sendFollowUp()
      expect(receipt).toMatchObject({
        state: 'ready',
        delivery: 'reopened',
        followUpOf: fixture.dispatchId,
        launch: {
          requested: {
            agent: 'grok',
            model: 'magpie/muse/muse-uncensored',
            effort: 'high'
          },
          effective: {
            agent: 'grok',
            model: 'magpie/newapi/deepseek-v4.1-flash',
            effort: 'max'
          }
        },
        warning:
          "not applying model magpie/muse/muse-uncensored / effort high to the worker's reopened chat: the saved chat options did not change; it kept model magpie/newapi/deepseek-v4.1-flash / effort max."
      })
      expect(fixture.records.get(REOPENED_WORKER_SESSION)?.options).toEqual({
        model: 'magpie/newapi/deepseek-v4.1-flash',
        effort: 'max'
      })
      expect(warn).toHaveBeenCalledWith(
        '[orchestration] worker follow-up kept its reopened chat settings',
        expect.objectContaining({ sessionId: REOPENED_WORKER_SESSION })
      )
    } finally {
      setStructuredAgentSessionHost(null)
    }
  })
})
