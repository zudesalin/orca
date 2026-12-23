import { describe, expect, it } from 'vitest'
import {
  BOT_TAKE_OVER_CONTEXT_MAX,
  BOT_TAKE_OVER_GOAL_MAX,
  BotTakeOverSchema,
  botTakeOverKickoff,
  boundBotTakeOverContext,
  withBotTakeOverContext
} from './bot-take-over'

describe('botTakeOverKickoff', () => {
  it('names the workspace absolute path and tells the bot to use full paths on macOS and Windows path shapes', () => {
    const macKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-1::/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: []
    })
    expect(macKickoff).toContain(
      'Its path is /Users/alex/projects/demo-app; use full paths under it when pointing at its files'
    )

    const winBackslashKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-2::C:\\Users\\alex\\projects\\demo-app', name: 'demo-app' },
      agents: [],
      goal: 'Summarize the latest report.'
    })
    expect(winBackslashKickoff).toContain(
      'Its path is C:\\Users\\alex\\projects\\demo-app; use full paths under it when pointing at its files'
    )

    const winSlashKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-3::C:/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: []
    })
    expect(winSlashKickoff).toContain(
      'Its path is C:/Users/alex/projects/demo-app; use full paths under it when pointing at its files'
    )

    const folderInstanceKickoff = botTakeOverKickoff({
      workspace: {
        id: 'repo-4::/Users/alex/notes::workspace:12345678-1234-1234-1234-123456789abc',
        name: 'notes'
      },
      agents: []
    })
    expect(folderInstanceKickoff).toContain(
      'Its path is /Users/alex/notes; use full paths under it when pointing at its files'
    )

    const trailingSpaceKickoff = botTakeOverKickoff({
      workspace: { id: 'repo-5::/Users/alex/projects/demo-app ', name: 'demo-app' },
      agents: []
    })
    expect(trailingSpaceKickoff).toContain(
      'Its path is /Users/alex/projects/demo-app ; use full paths under it when pointing at its files'
    )
  })

  it('passes a handed-over worker and what it was doing to the bot in its main chat', () => {
    const kickoff = botTakeOverKickoff({
      workspace: { id: 'repo-1::/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: ['Claude'],
      worker: {
        dispatchId: 'dispatch-1',
        title: 'Fix login redirect',
        agent: 'claude',
        state: 'working',
        branch: 'fix/login',
        spec: 'Fix the login redirect and rerun the tests.',
        progress: 'Tests failing on the redirect.',
        summary: 'Found the redirect loop.'
      }
    })

    expect(kickoff).toContain('Its worker "Fix login redirect" (claude, state: working)')
    expect(kickoff).toContain('Its branch is fix/login.')
    expect(kickoff).toContain('Its latest progress note: Tests failing on the redirect.')
    expect(kickoff).toContain(
      'What it was asked to do:\n\nFix the login redirect and rerun the tests.'
    )
    expect(kickoff).toContain('What it last reported:\n\nFound the redirect loop.')
  })

  it('does not claim the workspace moved when handing off into the main chat in place', () => {
    const kickoff = botTakeOverKickoff({
      workspace: { id: 'repo-1::/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: ['Claude', 'Codex'],
      context: 'Continue the login redirect fix.',
      handOffToMain: true
    })

    expect(kickoff).toContain("Orca left it where it is, so don't move it.")
    expect(kickoff).not.toContain('Orca already moved it under your home')
    expect(kickoff).toContain('Its agents stay where they are: Claude, Codex.')
    expect(kickoff).not.toContain('now work for you')
    expect(kickoff).toContain('Continue the login redirect fix.')
    expect(() =>
      BotTakeOverSchema.parse({
        workspace: { id: 'repo-1::/tmp/demo', name: 'demo' },
        agents: [],
        handOffToMain: true
      })
    ).not.toThrow()
  })

  it('rejects a handed-over worker without a dispatch id', () => {
    expect(() =>
      BotTakeOverSchema.parse({
        workspace: { id: 'repo-1::/tmp/demo', name: 'demo' },
        agents: [],
        worker: { dispatchId: '', title: 'Fix login' }
      })
    ).toThrow()
  })

  it('passes saved-session context to the bot instead of asking what to do with the workspace', () => {
    const kickoff = botTakeOverKickoff({
      workspace: { id: 'repo-1::/Users/alex/projects/demo-app', name: 'demo-app' },
      agents: ['Claude'],
      context: 'Continue work from the prior session: fix auth.ts, then run the tests.'
    })

    expect(kickoff).toContain('fix auth.ts, then run the tests.')
    expect(kickoff).not.toContain('Your owner gave no goal for it yet.')
    expect(kickoff).not.toContain('What should I do with it?')
  })
})

describe('bot take-over hand-off context', () => {
  it('bounds oversized context to the schema limit, keeping the start and the closing instructions', () => {
    const start = 'Start of the session context.'
    const finish = 'Final instructions: continue the remaining work.'
    const bounded = boundBotTakeOverContext(
      `${start}${'x'.repeat(BOT_TAKE_OVER_CONTEXT_MAX * 2)}${finish}`
    )

    expect(bounded.length).toBeLessThanOrEqual(BOT_TAKE_OVER_CONTEXT_MAX)
    expect(bounded.startsWith(start)).toBe(true)
    expect(bounded.endsWith(finish)).toBe(true)
    expect(() =>
      BotTakeOverSchema.parse({
        workspace: { id: 'repo-1::/tmp/demo', name: 'demo' },
        agents: [],
        context: bounded
      })
    ).not.toThrow()
  })

  it('sends context on hosts that take it and falls back to the bounded goal on older hosts', () => {
    const takeOver = {
      workspace: { id: 'repo-1::/tmp/demo', name: 'demo' },
      agents: []
    }

    expect(withBotTakeOverContext(takeOver, '  saved session context  ', true)).toEqual({
      ...takeOver,
      context: 'saved session context'
    })

    const legacy = withBotTakeOverContext(
      takeOver,
      `saved session context ${'y'.repeat(BOT_TAKE_OVER_GOAL_MAX * 2)}`,
      false
    )
    expect(legacy.context).toBeUndefined()
    expect(legacy.goal?.startsWith('saved session context ')).toBe(true)
    expect(legacy.goal?.length).toBeLessThanOrEqual(BOT_TAKE_OVER_GOAL_MAX)
    expect(() => BotTakeOverSchema.parse(legacy)).not.toThrow()
  })

  it('rejects context past the schema limit', () => {
    expect(() =>
      BotTakeOverSchema.parse({
        workspace: { id: 'repo-1::/tmp/demo', name: 'demo' },
        agents: [],
        context: 'x'.repeat(BOT_TAKE_OVER_CONTEXT_MAX + 1)
      })
    ).toThrow()
  })
})
