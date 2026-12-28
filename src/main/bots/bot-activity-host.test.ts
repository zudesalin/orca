import { describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotHandedAgentObservation } from '../../shared/bots/work/bot-activity-handed-agents'
import { readBotHandedAgents } from './work/bot-activity-host'
import { makeTestBot } from './core/bot.test-fixture'

const MAIN = 'wt-main'
const ORCA = makeTestBot({ id: 'orca', folderWorkspaceId: 'orca-home' })
const MODELS = makeTestBot({ id: 'models', folderWorkspaceId: 'models-home' })

function statusRow(
  paneKey: string,
  worktreeId: string,
  dispatchId?: string
): AgentStatusIpcPayload {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read only touches these status fields.
  return {
    paneKey,
    worktreeId,
    state: 'working',
    prompt: 'work',
    stateStartedAt: 1,
    receivedAt: 1,
    connectionId: null,
    ...(dispatchId ? { orchestration: { dispatchId } } : {})
  } as AgentStatusIpcPayload
}

const rows = new Map([
  ['pane-orca', statusRow('pane-orca', MAIN, 'ctx_orca')],
  ['pane-models', statusRow('pane-models', MAIN, 'ctx_models')],
  ['pane-manual', statusRow('pane-manual', MAIN)]
])

const starters: Record<string, string> = { ctx_orca: ORCA.id, ctx_models: MODELS.id }

function handedFor(bot: typeof ORCA, paired: readonly BotHandedAgentObservation[] = []) {
  return readBotHandedAgents(
    {
      handedWorktreeIds: async () => new Set([MAIN]),
      dispatchStarterBotId: (dispatchId) => starters[dispatchId] ?? null,
      agentNamer: () => (row) => row.paneKey,
      pairedHandedAgents: async () => paired
    },
    bot,
    rows
  )
}

describe('readBotHandedAgents', () => {
  it("credits a handed workspace's worker to the bot whose chat started its Dispatch", async () => {
    expect((await handedFor(MODELS)).map((row) => row.paneKey)).toEqual([
      'pane-models',
      'pane-manual'
    ])
    expect((await handedFor(ORCA)).map((row) => row.paneKey)).toEqual(['pane-orca', 'pane-manual'])
  })

  it('keeps handed workspace agents when the host resolves no Dispatch starter and paired agents stay', async () => {
    const paired: BotHandedAgentObservation = {
      paneKey: 'pane-paired',
      entry: { state: 'working', prompt: 'remote', stateStartedAt: 1 },
      worktreeId: MAIN
    }
    const agents = await readBotHandedAgents(
      { handedWorktreeIds: async () => new Set([MAIN]), pairedHandedAgents: async () => [paired] },
      MODELS,
      new Map([['pane-orca', statusRow('pane-orca', MAIN, 'ctx_orca')]])
    )
    expect(agents.map((row) => row.paneKey)).toEqual(['pane-orca', 'pane-paired'])
  })
})
