import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../../shared/bots/core/bot.test-fixture'
import { isBotGroupMemberSession } from '../../../../../../../shared/bots/groups/bot-group'
import type { TuiAgent } from '../../../../../../../shared/agent-launch/catalog/tui-agent'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { refuse } from '../../../../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '../../../../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../../../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { GlobalSettings } from '../../../../../../../shared/settings/global-settings-types'
import { folderWorkspaceKey } from '../../../../../../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentRuntimeMetadata } from '../../../../../agent-session/installation/structured-agent-runtime-metadata'
import { runtimeBotGroups } from '../../../../../../bots/groups/bot-group-runtime'
import type { OrchestrationSessionCaller } from '../../../../../orchestration/addressing/orchestration-caller-identity'
import '../../../../../orchestration/db/contract-constants'
import '../../../../../orchestration/db/messages/mailbox-routing-page'
import '../../../../../orchestration/db/dispatch-row-writer'
import '../../../../../orchestration/db/attempt-outcome-projection'
import { createWorkerReleaseFixture } from '../release/worker-release.test-fixture'
import { startWorker } from '../worker-start-method'

const HOME_SESSION = testOrcaSessionId('0f7c1b2a-4d3e-4a90-9b6f-2a1c8d5e7f01')
const OTHER_HOME_SESSION = testOrcaSessionId('5c3a9e6f-1b2d-4e8a-8c47-9d0f2b6a1e35')
const GROUP_SESSION = testOrcaSessionId('bot-group-member-2f8a4c1e-6b7d-4e9a-9c0b-1d2e3f4a5b6c')
const HOME_FOLDER = 'home-orca'
const OTHER_HOME_FOLDER = 'home-other'
const HOME_WORKSPACE = folderWorkspaceKey(HOME_FOLDER)
const OTHER_HOME_WORKSPACE = folderWorkspaceKey(OTHER_HOME_FOLDER)
const OUTSIDE_WORKSPACE = folderWorkspaceKey('shared-project')

const GROK_SETTINGS: Partial<GlobalSettings> = {
  nativeChatPermissionMode: 'full-access',
  agentLaunchChoices: {
    grok: { model: 'grok-4.7', options: { effort: 'low' } }
  }
}

function orcaBot(overrides: Partial<Bot> = {}): Bot {
  return makeTestBot({
    id: 'orca',
    name: 'Orca',
    folderWorkspaceId: HOME_FOLDER,
    agent: 'grok',
    chatSessionId: HOME_SESSION,
    ...overrides
  })
}

function callerIn(sessionId: OrcaSessionId, workspaceId: string): OrchestrationSessionCaller {
  return {
    address: formatOrcaSessionAddress(sessionId),
    terminalHandle: null,
    paneKey: null,
    orcaSessionId: sessionId,
    sessionId,
    workspaceId
  }
}

function chatRecord(args: {
  sessionId: OrcaSessionId
  workspaceId: string
  provider: string
  options?: Record<string, string>
  permissionMode?: string
}): AgentSessionRecord {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: args.sessionId }))
  return {
    ...base,
    location: {
      ...base.location,
      workspaceId: args.workspaceId,
      workspaceKind: args.workspaceId.startsWith('folder:') ? 'folder' : 'git-worktree'
    },
    provider: args.provider,
    permissionMode: args.permissionMode ?? 'full-access',
    ...(args.options ? { options: args.options } : {})
  }
}

async function withBotChatHost(
  args: {
    bots: readonly Bot[]
    records: readonly AgentSessionRecord[]
    settings?: Partial<GlobalSettings>
    botsEnabled?: boolean
  },
  run: (ctx: {
    create: ReturnType<typeof createHostCreate>
    start: (startArgs: {
      caller: OrchestrationSessionCaller
      agent: TuiAgent
      model?: string
      effort?: string
    }) => Promise<unknown>
  }) => Promise<void>
): Promise<void> {
  const { db, runtime } = createWorkerReleaseFixture()
  const create = createHostCreate()
  const recordById = new Map(args.records.map((record) => [record.sessionId, record]))
  const lineageRevision = {}
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: HOME_SESSION }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub supplies only the settings read by worker start and chat seeding.
  vi.spyOn(runtime.parts.host, 'requireStore').mockReturnValue({
    getSettings: () => ({
      nativeChatProviders: { grok: true },
      ...args.settings
    })
  } as never)
  vi.spyOn(runtime.parts.bots.records, 'enabled').mockReturnValue(args.botsEnabled ?? true)
  vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([...args.bots])
  vi.spyOn(runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: true
  })
  vi.spyOn(runtime.parts.chatHost, 'ensureStructuredAgentSessionHost').mockResolvedValue()
  vi.spyOn(runtime.parts.chatHost, 'resolveStructuredAgentSessionCreateIntent').mockImplementation(
    async ({ envelope, agent: provider }) => ({
      envelope: { ...envelope, expectedRuntimeFence: null, payloadFingerprint: '' },
      provider,
      agent: provider,
      runtimeKind: 'native',
      location: base.location,
      accountHome: base.accountHome,
      options: runtime.parts.chatHost.structuredAgentSessionLaunchSeedOptions(provider)
    })
  )
  const host = {
    create,
    captureAgentStartDestination: () => null,
    currentWork: () => null,
    publishBackgroundTasks: () => {},
    reads: { childLaunchPermissionMode: () => undefined },
    deps: {
      adapter: {
        runningPermissionMode: () => undefined,
        permissionModeRequiresAcquisition: () => false
      },
      store: {
        getRecord: (id: string) => recordById.get(id) ?? null,
        getConversation: (id: string) => {
          const record = recordById.get(id)
          return record ? agentSessionConversationView(record) : null
        },
        listConversations: () =>
          [...recordById.values()].map((record) => agentSessionConversationView(record)),
        listClearedFrom: () => [],
        lineageRevision: () => lineageRevision,
        isSessionUnreadable: () => false,
        getOperationRow: () => null
      },
      agents: {
        definition: (provider: string) =>
          structuredAgentRuntimeMetadata(provider)?.definition ?? null
      }
    }
  }
  const groupRecord = args.records.find((record) => isBotGroupMemberSession(record.sessionId))
  if (groupRecord) {
    const groups = runtimeBotGroups(runtime)
    groups.store.put({
      id: 'daily-dev',
      name: 'Daily Dev',
      hostId: 'local',
      revision: 1,
      folder: 'daily-dev',
      folderWorkspaceId: HOME_WORKSPACE,
      createdAt: 0,
      members: [{ botId: 'orca', sessionId: groupRecord.sessionId }],
      replyMode: { kind: 'all' }
    })
    vi.spyOn(groups, 'recordWorker').mockResolvedValue()
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub ends the launch at host create and supplies the reads made before it.
  setStructuredAgentSessionHost(host as never)
  try {
    await run({
      create,
      start: (startArgs) =>
        startWorker(
          {
            from: startArgs.caller.address,
            spec: 'Do work',
            agent: startArgs.agent,
            ...(startArgs.model ? { model: startArgs.model } : {}),
            ...(startArgs.effort ? { effort: startArgs.effort } : {})
          },
          { runtime, orchestrationCaller: startArgs.caller }
        )
    })
  } finally {
    setStructuredAgentSessionHost(null)
    db.close()
    vi.restoreAllMocks()
  }
}

function createHostCreate() {
  return vi.fn<StructuredAgentSessionHost['create']>().mockResolvedValue({
    ok: false,
    refusal: refuse(
      'agent_session_operation_invalid',
      { reason: 'requestMalformed' },
      'Test stops at chat creation.'
    )
  })
}

it('follows the bot Home Chat model and effort when the worker names none', async () => {
  await withBotChatHost(
    {
      bots: [orcaBot()],
      records: [
        chatRecord({
          sessionId: HOME_SESSION,
          workspaceId: HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'high' }
        })
      ],
      settings: GROK_SETTINGS
    },
    async ({ create, start }) => {
      const receipt = await start({ caller: callerIn(HOME_SESSION, HOME_WORKSPACE), agent: 'grok' })

      expect(receipt).toMatchObject({
        mode: { mode: 'structured' },
        launch: {
          requested: {
            agent: 'grok',
            model: 'magpie/newapi/deepseek-v4.1-flash',
            effort: 'high'
          },
          effective: {
            agent: 'grok',
            model: 'magpie/newapi/deepseek-v4.1-flash',
            effort: 'high'
          }
        }
      })
      expect(create).toHaveBeenCalledTimes(1)
      expect(create.mock.lastCall?.[1].options).toEqual({
        model: 'magpie/newapi/deepseek-v4.1-flash',
        effort: 'high',
        permissionMode: 'full-access'
      })
    }
  )
})

it('gives each bot the model and effort of its own Home Chat', async () => {
  const otherBot = makeTestBot({
    id: 'other',
    name: 'Other',
    folderWorkspaceId: OTHER_HOME_FOLDER,
    agent: 'grok',
    chatSessionId: OTHER_HOME_SESSION
  })
  await withBotChatHost(
    {
      bots: [orcaBot(), otherBot],
      records: [
        chatRecord({
          sessionId: HOME_SESSION,
          workspaceId: HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'high' }
        }),
        chatRecord({
          sessionId: OTHER_HOME_SESSION,
          workspaceId: OTHER_HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/qwen4/muse-uncensored', effort: 'medium' }
        })
      ],
      settings: GROK_SETTINGS
    },
    async ({ create, start }) => {
      await start({ caller: callerIn(HOME_SESSION, HOME_WORKSPACE), agent: 'grok' })
      await start({ caller: callerIn(OTHER_HOME_SESSION, OTHER_HOME_WORKSPACE), agent: 'grok' })

      expect(create.mock.calls.map(([, invocation]) => invocation.options)).toEqual([
        {
          model: 'magpie/newapi/deepseek-v4.1-flash',
          effort: 'high',
          permissionMode: 'full-access'
        },
        {
          model: 'magpie/qwen4/muse-uncensored',
          effort: 'medium',
          permissionMode: 'full-access'
        }
      ])
    }
  )
})

it('keeps explicit --model and --effort over the bot Home Chat selection', async () => {
  await withBotChatHost(
    {
      bots: [orcaBot()],
      records: [
        chatRecord({
          sessionId: HOME_SESSION,
          workspaceId: HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'high' }
        })
      ],
      settings: GROK_SETTINGS
    },
    async ({ create, start }) => {
      const receipt = await start({
        caller: callerIn(HOME_SESSION, HOME_WORKSPACE),
        agent: 'grok',
        model: 'grok-4.7',
        effort: 'xhigh'
      })

      expect(receipt).toMatchObject({
        mode: { mode: 'structured' },
        launch: {
          requested: { agent: 'grok', model: 'grok-4.7', effort: 'xhigh' },
          effective: { agent: 'grok', model: 'grok-4.7', effort: 'xhigh' }
        }
      })
      expect(create.mock.lastCall?.[1].options).toEqual({
        model: 'grok-4.7',
        effort: 'xhigh',
        permissionMode: 'full-access'
      })
    }
  )
})

it('follows the group chat model and effort when a bot starts a worker there', async () => {
  await withBotChatHost(
    {
      bots: [orcaBot()],
      records: [
        chatRecord({
          sessionId: HOME_SESSION,
          workspaceId: HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'high' }
        }),
        chatRecord({
          sessionId: GROUP_SESSION,
          workspaceId: HOME_WORKSPACE,
          provider: 'grok',
          options: { model: 'magpie/qwen4/muse-uncensored', effort: 'medium' }
        })
      ],
      settings: GROK_SETTINGS
    },
    async ({ create, start }) => {
      const receipt = await start({
        caller: callerIn(GROUP_SESSION, HOME_WORKSPACE),
        agent: 'grok'
      })

      expect(receipt).toMatchObject({
        mode: { mode: 'structured' },
        launch: {
          requested: {
            agent: 'grok',
            model: 'magpie/qwen4/muse-uncensored',
            effort: 'medium'
          },
          effective: {
            agent: 'grok',
            model: 'magpie/qwen4/muse-uncensored',
            effort: 'medium'
          }
        }
      })
      expect(create.mock.lastCall?.[1].options).toEqual({
        model: 'magpie/qwen4/muse-uncensored',
        effort: 'medium',
        permissionMode: 'full-access'
      })

      await start({
        caller: callerIn(GROUP_SESSION, HOME_WORKSPACE),
        agent: 'grok',
        model: 'grok-4.7',
        effort: 'xhigh'
      })
      expect(create.mock.lastCall?.[1].options).toEqual({
        model: 'grok-4.7',
        effort: 'xhigh',
        permissionMode: 'full-access'
      })
    }
  )
})

it.each<{
  name: string
  workspaceId: string
  records: readonly AgentSessionRecord[]
}>([
  {
    name: 'the Home Chat record is missing',
    workspaceId: HOME_WORKSPACE,
    records: []
  },
  {
    name: 'the Home Chat has no model selected',
    workspaceId: HOME_WORKSPACE,
    records: [
      chatRecord({
        sessionId: HOME_SESSION,
        workspaceId: HOME_WORKSPACE,
        provider: 'grok'
      })
    ]
  },
  {
    name: 'the caller is outside every bot Home',
    workspaceId: OUTSIDE_WORKSPACE,
    records: [
      chatRecord({
        sessionId: HOME_SESSION,
        workspaceId: HOME_WORKSPACE,
        provider: 'grok',
        options: { model: 'magpie/newapi/deepseek-v4.1-flash', effort: 'high' }
      })
    ]
  },
  {
    name: 'the Home Chat runs another agent',
    workspaceId: HOME_WORKSPACE,
    records: [
      chatRecord({
        sessionId: HOME_SESSION,
        workspaceId: HOME_WORKSPACE,
        provider: 'claude',
        options: { model: 'claude-sonnet-4-6', effort: 'high' }
      })
    ]
  }
])('falls back to the existing seed when $name', async (scenario) => {
  await withBotChatHost(
    {
      bots: [orcaBot()],
      records: scenario.records,
      settings: GROK_SETTINGS
    },
    async ({ create, start }) => {
      const receipt = await start({
        caller: callerIn(HOME_SESSION, scenario.workspaceId),
        agent: 'grok'
      })

      expect(receipt).toMatchObject({ mode: { mode: 'structured' } })
      expect(create.mock.lastCall?.[1].options).toEqual({
        model: 'grok-4.7',
        effort: 'low',
        permissionMode: 'full-access'
      })
    }
  )
})
