import { describe, expect, it } from 'vitest'
import { buildBotTakeOver, botTakeOverForWorktree } from './bot-take-over-source'

const worktree = {
  id: 'orca::/Users/me/orca/workspaces/fix-login',
  displayName: 'fix-login',
  repoId: 'orca',
  hostId: 'runtime:env-1' as const
}

const store = {
  repos: [{ id: 'orca', displayName: 'orca' }],
  runtimeEnvironments: [{ id: 'env-1', name: 'Studio Mac' }]
}

describe('bot take-over source', () => {
  it('names the project, paired computer and environment of a remote workspace', () => {
    expect(botTakeOverForWorktree(store, worktree, ['claude', 'codex'])).toEqual({
      workspace: {
        id: worktree.id,
        name: 'fix-login',
        project: 'orca',
        computer: 'Studio Mac',
        environment: 'env-1'
      },
      agents: ['Claude', 'Codex']
    })
  })

  it('omits the computer for a local workspace and when the paired computer has no name', () => {
    expect(botTakeOverForWorktree(store, { ...worktree, hostId: 'local' }, ['claude'])).toEqual({
      workspace: { id: worktree.id, name: 'fix-login', project: 'orca' },
      agents: ['Claude']
    })

    expect(
      botTakeOverForWorktree(
        { ...store, runtimeEnvironments: [] },
        { ...worktree, repoId: 'unknown' },
        []
      )
    ).toEqual({
      workspace: { id: worktree.id, name: 'fix-login', environment: 'env-1' },
      agents: []
    })
  })

  it('keeps formatted agent labels from the sidebar vocabulary', () => {
    expect(
      buildBotTakeOver(worktree, ['gemini', 'custom-agent'], 'orca', undefined, 'env-1')
    ).toEqual({
      workspace: {
        id: worktree.id,
        name: 'fix-login',
        project: 'orca',
        environment: 'env-1'
      },
      agents: ['Gemini', 'custom-agent']
    })
  })
})
