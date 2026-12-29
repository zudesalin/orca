import { describe, expect, it } from 'vitest'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  botIdsForAgentListPanes,
  botPhaseChangeScopes,
  type BotPaneFacts
} from './core/bot-change-notices'

const SESSION = testOrcaSessionId('orca-chat')

function paneFacts(overrides: Partial<BotPaneFacts> = {}): BotPaneFacts {
  return {
    botOfWorkspace: () => 'models',
    botOfPane: () => 'orca',
    groupRoomOf: () => null,
    terminalDispatch: () => 'dispatch_test',
    workerPhase: () => {},
    readEveryBot: () => true,
    ...overrides
  }
}

describe('botPhaseChangeScopes', () => {
  it('scopes a worker phase change to the Dispatch starter before the workspace home', () => {
    const change = {
      kind: 'working',
      paneKey: chatPaneKey(SESSION),
      workspace: { worktreeId: 'wt-main' }
    }
    expect(botPhaseChangeScopes(change, paneFacts())).toEqual([
      { botIds: ['orca'], kinds: ['status', 'workers'] }
    ])
    expect(botPhaseChangeScopes(change, paneFacts({ botOfPane: () => null }))).toEqual([
      { botIds: ['models'], kinds: ['status', 'workers'] }
    ])
  })
})

describe('botIdsForAgentListPanes', () => {
  const panes = new Set([chatPaneKey(SESSION)])
  const base = {
    hasBots: () => true,
    botOfHomeWorkspace: () => 'models',
    workspaceOfSession: () => 'wt-models',
    hasSessionRecords: () => true,
    workspaceOfPane: () => null
  }

  it('credits an agent list change to the indexed Dispatch owner before the workspace home', () => {
    expect(botIdsForAgentListPanes(panes, { ...base, botOfSession: () => 'orca' })).toEqual([
      'orca'
    ])
    expect(botIdsForAgentListPanes(panes, { ...base, botOfSession: () => null })).toEqual([
      'models'
    ])
    expect(botIdsForAgentListPanes(panes, base)).toEqual(['models'])
  })
})
