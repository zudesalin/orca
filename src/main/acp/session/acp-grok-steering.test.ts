import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CURSOR_LAUNCH_SPEC } from '../../cursor/cursor-acp-launch-spec'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { HOST_TEST_SESSION } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import type { AgentMessageSource } from '../../../shared/agent-session/journal/agent-session-message-source'
import { agentJournalSubmissionKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { AcpScriptedAgent } from '../process/testing/acp-scripted-agent.test-support'
import { acpStructuredAgentDefinition } from './acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from './acp-structured-session-adapter'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_sender', dispatchId: null, messages: [] }
}
const PROMPT = 'session/prompt'
const CANCEL = 'session/cancel'
const INTERJECT = '_x.ai/interject'
const SESSION = 'native-session'
const MAIL_TEXT = 'Follow the coordinator instructions.'
const STEERING = { steering: { supported: true } }
const disposals: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const dispose of disposals.splice(0)) {
    await dispose()
  }
})

async function openChat(meta: unknown, provider: 'omp' | 'cursor' | 'grok' = 'omp') {
  const spec = {
    ...(provider === 'omp'
      ? acpLaunchSpecFor('omp')!
      : provider === 'grok'
        ? acpLaunchSpecFor('grok')!
        : CURSOR_LAUNCH_SPEC),
    resumePreference: 'resume' as const
  }
  const agentsList: AcpScriptedAgent[] = []
  const makeAgent = () => {
    const next = new AcpScriptedAgent()
    next.on('initialize', (request) =>
      next.reply(request, {
        protocolVersion: 1,
        ...(provider === 'omp'
          ? { agentInfo: { name: 'omp', title: 'omp', version: '19.1.0' } }
          : provider === 'grok'
            ? { agentInfo: { name: 'grok', title: 'Grok', version: '1.0.112' } }
            : {}),
        agentCapabilities: { sessionCapabilities: { resume: {} } },
        ...(meta === undefined ? {} : { _meta: meta })
      })
    )
    const models = { currentModelId: 'm', availableModels: [{ modelId: 'm', name: 'M' }] }
    next.on('session/new', (r) => next.reply(r, { sessionId: SESSION, models }))
    next.on('session/resume', (r) => next.reply(r, { sessionId: SESSION, models }))
    if (provider === 'grok') {
      next.on('_x.ai/task/kill', (r) => next.reply(r, { error: null, result: {} }))
      next.on('_x.ai/subagent/cancel', (r) => next.reply(r, { error: null, result: {} }))
    }
    agentsList.push(next)
    return next
  }
  const agent = makeAgent()
  const resume = (id?: string) =>
    id ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] } : null
  const launch = async (input?: {
    identity?: { providerHandle?: { nativeId: string } | null }
  }) => ({
    spec,
    command: spec.command,
    prefixArgs: [],
    args: [],
    cwd: tmpdir(),
    env: {},
    envToDelete: [],
    fullAccess: false,
    resume: resume(input?.identity?.providerHandle?.nativeId)
  })
  let host: StructuredAgentSessionHost | undefined
  let connectCount = 0
  const adapter = new AcpStructuredSessionAdapter({
    spec,
    resolveLaunch: launch,
    readLaunch: () => launch(),
    dataDirectory: tmpdir(),
    readProcessStartTime: async () => 1,
    stopGraceMs: 4_000,
    connect: (input, connectOptions) => {
      const child = new FakeAcpChild(
        input,
        connectOptions,
        connectCount++ === 0 ? agent : makeAgent()
      )
      return child
    },
    onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
    onEvent: (event) => host?.handleAdapterEvent(event)
  })
  const agents = new StructuredAgentRegistry([
    { definition: acpStructuredAgentDefinition(spec), adapter }
  ])
  const router = new StructuredAgentSessionAdapterRouter(agents, () => adapter.closeAll())
  const rig = await createQueuedMessageTestRig({
    attach: {
      provider,
      agent: provider,
      providerHandle: undefined,
      accountHome: {
        variable:
          provider === 'omp'
            ? 'PI_CODING_AGENT_DIR'
            : provider === 'grok'
              ? 'GROK_HOME'
              : 'CURSOR_CONFIG_DIR',
        path: join(tmpdir(), 'agent-account')
      }
    },
    hostDeps: { agents, adapter: router }
  })
  host = rig.host
  disposals.push(async () => {
    await router.closeAll()
    await rig.dispose()
    agentsList.forEach((scripted) => scripted.close())
  })
  const request = async (method: string, index = 0) => {
    const frames = () => agent.frames.filter((frame) => frame.method === method)
    await vi.waitFor(() => expect(frames(), JSON.stringify(agent.frames)).toHaveLength(index + 1), {
      timeout: 15_000
    })
    return frames()[index]!
  }
  const send = rig.send('Keep working.')
  expect(await send.result).toMatchObject({ ok: true })
  const first = await request(PROMPT)
  if (provider === 'grok') {
    const promptId = (first.params as { _meta?: { promptId?: string } } | undefined)?._meta
      ?.promptId
    agent.notify('session/update', {
      sessionId: SESSION,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Working.' }
      },
      _meta: { promptId }
    })
  }
  await eventually(async () => {
    expect(await rig.submission(send.id)).toMatchObject({ dispatchState: 'accepted' })
  })
  const finish = async (stopReason: 'end_turn' | 'cancelled' = 'end_turn') => {
    agent.reply(first, { stopReason })
    await eventually(async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({
                kind: 'turn',
                userItemId: agentJournalSubmissionKey(send.id),
                state: stopReason === 'end_turn' ? 'completed' : 'interrupted'
              })
            })
          ])
        }
      })
    })
  }
  const defaultMail = async () => {
    const result = await rig.send(MAIL_TEXT, undefined, { internal: true, from: MAIL }).result
    if (!result.ok) {
      throw new Error(`Expected a mail send: ${JSON.stringify(result)}`)
    }
    return 'queued' in result.value
      ? { draft: result.value.queued.messageId, queued: true as const }
      : { draft: result.value.clientMessageId, queued: false as const }
  }
  const submissions = async (draft: string) => {
    await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    const journal = rig.host.collaboratorsForTests().sessions.get(HOST_TEST_SESSION)!.journal
    return (await journal.reads.input({ kind: 'linked-to', messageId: draft })).submissions
  }
  const endedTurns = async (count: number) => {
    const read = async () => {
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      return (history.ok ? history.page.items : []).flatMap((item) =>
        item.body.kind === 'turn' ? [item.body] : []
      )
    }
    await eventually(async () => {
      expect((await read()).filter((turn) => turn.state !== 'running')).toHaveLength(count)
    })
    return read()
  }
  const methods = () =>
    agent.frames
      .map(({ method }) => method)
      .filter((method) => method === PROMPT || method === CANCEL || method === '_session/steering')
  return { rig, agent, request, finish, defaultMail, submissions, endedTurns, methods, first }
}

describe('ACP mail interjection', () => {
  it('interjects default mail into a running Grok turn through _x.ai/interject', async () => {
    const chat = await openChat(undefined, 'grok')
    const sent = await chat.defaultMail()
    expect(sent.queued).toBe(true)
    const interject = await chat.request(INTERJECT)
    expect(interject.params).toEqual({ sessionId: SESSION, text: MAIL_TEXT })
    chat.agent.reply(interject, { result: { status: 'queued' } })
    await eventually(async () => {
      expect(await chat.submissions(sent.draft)).toMatchObject([
        { dispatchState: 'accepted', answeredInTurn: { via: 'steer' } }
      ])
    })
    const [delivery] = await chat.submissions(sent.draft)
    const history = await chat.rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
    expect(history).toMatchObject({
      ok: true,
      page: {
        items: expect.arrayContaining([
          expect.objectContaining({
            itemId: agentJournalSubmissionKey(delivery.clientMessageId),
            body: expect.objectContaining({ blocks: [{ type: 'text', text: MAIL_TEXT }] })
          }),
          expect.objectContaining({
            itemId: delivery.answeredInTurn!.turnItemId,
            body: expect.objectContaining({ kind: 'turn', state: 'running' })
          })
        ])
      }
    })
    await chat.finish()
    expect(chat.methods()).toEqual([PROMPT])
    expect(chat.agent.frames.filter((frame) => frame.method === INTERJECT)).toHaveLength(1)
  })

  it.each(['malformed', 'rpc-error'] as const)(
    'waits for the Grok turn then prompts default mail once when interjecting %s',
    async (failure) => {
      const chat = await openChat(undefined, 'grok')
      const sent = await chat.defaultMail()
      const interject = await chat.request(INTERJECT)
      if (failure === 'malformed') {
        chat.agent.reply(interject, { result: { status: 'unexpected' } })
      } else {
        chat.agent.fail(interject, -32601, 'Method not found')
      }
      await chat.submissions(sent.draft)
      expect(chat.methods()).toEqual([PROMPT])
      await chat.finish()
      const next = await chat.request(PROMPT, 1)
      expect(next.params).toMatchObject({
        sessionId: SESSION,
        prompt: [{ type: 'text', text: MAIL_TEXT }]
      })
      chat.agent.reply(next, { stopReason: 'end_turn' })
      await eventually(async () => {
        expect(await chat.submissions(sent.draft)).toMatchObject([{ dispatchState: 'accepted' }])
      })
      expect(chat.methods()).toEqual([PROMPT, PROMPT])
    }
  )

  it('cancels a queue-only ACP turn and prompts default mail next', async () => {
    const chat = await openChat(undefined, 'cursor')
    const sent = await chat.defaultMail()
    await chat.request(CANCEL)
    await chat.finish('cancelled')
    const next = await chat.request(PROMPT, 1)
    expect(next.params).toEqual({ sessionId: SESSION, prompt: [{ type: 'text', text: MAIL_TEXT }] })
    chat.agent.reply(next, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.submissions(sent.draft)).toMatchObject([{ dispatchState: 'accepted' }])
    })
    expect(chat.methods()).toEqual([PROMPT, CANCEL, PROMPT])
    const [steered, answered] = await chat.endedTurns(2)
    expect(steered).toMatchObject({ outcome: 'cancellation', steered: true })
    expect(answered).toMatchObject({ outcome: 'success' })
  })

  it('delivers default mail as the next prompt when the chat is idle', async () => {
    const chat = await openChat(STEERING)
    await chat.finish()
    const sent = await chat.defaultMail()
    expect(sent.queued).toBe(false)
    const next = await chat.request(PROMPT, 1)
    expect(next.params).toEqual({ sessionId: SESSION, prompt: [{ type: 'text', text: MAIL_TEXT }] })
    chat.agent.reply(next, { stopReason: 'end_turn' })
    await eventually(async () => {
      expect(await chat.rig.submission(sent.draft)).toMatchObject({ dispatchState: 'accepted' })
    })
    expect(chat.methods()).toEqual([PROMPT, PROMPT])
  })
})
