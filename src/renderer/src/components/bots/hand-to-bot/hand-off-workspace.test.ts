import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const mocks = vi.hoisted(() => ({
  botHomeParentFor: vi.fn(),
  moveUnderParent: vi.fn(),
  placementOf: vi.fn(),
  restorePlacement: vi.fn(),
  takeOverWorkspace: vi.fn()
}))

vi.mock('./hand-to-bot-workspace', () => ({
  botHomeParentFor: mocks.botHomeParentFor,
  moveUnderParent: mocks.moveUnderParent,
  placementOf: mocks.placementOf,
  restorePlacement: mocks.restorePlacement
}))
vi.mock('@/lib/bot-catalog', () => ({ takeOverWorkspace: mocks.takeOverWorkspace }))
vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('../core/bot-presentation', () => ({
  botErrorMessage: (error: unknown) =>
    error instanceof Error ? error.message : 'Something went wrong. Try again.',
  botFailureMessage: () => null
}))

import { translate } from '@/i18n/i18n'
import { handOffWorkspaceToBot, handOffWorkspaceToBotFailureMessage } from './hand-off-workspace'

const bot = makeTestBot({
  id: 'bot-builder',
  name: 'Builder',
  folderWorkspaceId: 'home-builder'
})
const home = { id: 'folder:home-builder' } as Worktree
const worktree = {
  id: 'orca::/Users/me/orca/workspaces/fix-login',
  displayName: 'fix-login',
  repoId: 'orca',
  hostId: 'local'
} as Worktree
const takeOver = {
  workspace: { id: worktree.id, name: 'fix-login', project: 'orca' },
  agents: ['Claude']
}

function reset(): void {
  vi.clearAllMocks()
  mocks.botHomeParentFor.mockReturnValue(home)
  mocks.moveUnderParent.mockResolvedValue(undefined)
  mocks.placementOf.mockReturnValue(null)
  mocks.restorePlacement.mockResolvedValue(undefined)
  mocks.takeOverWorkspace.mockResolvedValue('sess-1')
}

beforeEach(reset)

describe('handOffWorkspaceToBot', () => {
  it('refuses before moving when the bot has no usable home', async () => {
    mocks.botHomeParentFor.mockReturnValue(null)

    await expect(
      handOffWorkspaceToBot({ worktree, bot, takeOver, hostSupportsContext: true })
    ).resolves.toEqual({ ok: false, stage: 'cantMove' })
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    expect(mocks.takeOverWorkspace).not.toHaveBeenCalled()
  })

  it('moves under the bot home, then tells the bot in its Home chat with saved session context', async () => {
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      context: '  Continue from the saved session.  ',
      hostSupportsContext: true
    })

    expect(outcome).toEqual({ ok: true, sessionId: 'sess-1' })
    expect(mocks.moveUnderParent).toHaveBeenCalledWith(worktree, home)
    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(bot, {
      chat: 'home',
      takeOver: { ...takeOver, context: 'Continue from the saved session.' }
    })
    expect(mocks.moveUnderParent.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.takeOverWorkspace.mock.invocationCallOrder[0]
    )
  })

  it('carries a handed-over worker with its workspace into the target bot main chat', async () => {
    const workerTakeOver = {
      ...takeOver,
      worker: { dispatchId: 'dispatch-1', title: 'Fix login redirect', branch: 'fix/login' }
    }
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver: workerTakeOver,
      context: 'Continue from the saved session.',
      hostSupportsContext: true
    })

    expect(outcome).toEqual({ ok: true, sessionId: 'sess-1' })
    expect(mocks.moveUnderParent).toHaveBeenCalledWith(worktree, home)
    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(bot, {
      chat: 'home',
      takeOver: { ...workerTakeOver, context: 'Continue from the saved session.' }
    })
  })

  it('folds the context into the goal for hosts that do not take context', async () => {
    await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver: { ...takeOver, goal: 'Ship it today.' },
      context: 'Continue from the saved session.',
      hostSupportsContext: false
    })

    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(bot, {
      chat: 'home',
      takeOver: {
        ...takeOver,
        goal: 'Ship it today.\n\nContinue from the saved session.'
      }
    })
  })

  it('does not tell the bot when moving the workspace fails', async () => {
    mocks.moveUnderParent.mockRejectedValue(new Error('Move denied.'))

    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      context: 'Continue from the saved session.',
      hostSupportsContext: true
    })

    expect(outcome).toMatchObject({ ok: false, stage: 'move' })
    expect(mocks.takeOverWorkspace).not.toHaveBeenCalled()
    if (outcome.ok) {
      throw new Error('expected a failed hand-over')
    }
    expect(handOffWorkspaceToBotFailureMessage(translate, outcome, 'fix-login', bot)).toContain(
      'Could not hand fix-login over to Builder: Move denied.'
    )
  })

  it('puts the workspace back and says where it sits when the bot refuses the hand-over', async () => {
    mocks.placementOf.mockReturnValue(null)
    mocks.takeOverWorkspace.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'rpc-1',
        ok: false,
        error: { code: 'invalid_argument', message: 'Builder is busy with another takeover.' }
      })
    )

    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      context: 'Continue from the saved session.',
      hostSupportsContext: true
    })

    expect(outcome).toMatchObject({ ok: false, stage: 'notify', placement: 'restored' })
    expect(mocks.restorePlacement).toHaveBeenCalledWith(
      worktree,
      null,
      folderWorkspaceKey(bot.folderWorkspaceId)
    )
    if (outcome.ok) {
      throw new Error('expected a failed hand-over')
    }
    expect(handOffWorkspaceToBotFailureMessage(translate, outcome, 'fix-login', bot)).toBe(
      'Builder is busy with another takeover. fix-login stayed where it was.'
    )
  })

  it('hands into the bot main chat in place without moving or restoring the workspace', async () => {
    const workerTakeOver = {
      ...takeOver,
      worker: { dispatchId: 'dispatch-1', title: 'Fix login redirect', branch: 'fix/login' }
    }
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver: workerTakeOver,
      context: '  Continue from the saved session.  ',
      hostSupportsContext: true,
      mode: 'main',
      hostSupportsMainChat: true
    })

    expect(outcome).toEqual({ ok: true, sessionId: 'sess-1' })
    expect(mocks.botHomeParentFor).not.toHaveBeenCalled()
    expect(mocks.placementOf).not.toHaveBeenCalled()
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    expect(mocks.restorePlacement).not.toHaveBeenCalled()
    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(bot, {
      chat: 'home',
      takeOver: {
        ...workerTakeOver,
        context: 'Continue from the saved session.',
        handOffToMain: true
      }
    })
  })

  it('refuses main-chat hand-off on a host without the capability', async () => {
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      hostSupportsContext: true,
      mode: 'main',
      hostSupportsMainChat: false
    })

    expect(outcome).toEqual({ ok: false, stage: 'unsupported' })
    expect(mocks.takeOverWorkspace).not.toHaveBeenCalled()
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    if (outcome.ok) {
      throw new Error('expected a failed hand-over')
    }
    expect(handOffWorkspaceToBotFailureMessage(translate, outcome, 'fix-login', bot)).toContain(
      "Builder can't take a hand-off into its main chat from here."
    )
  })

  it('keeps the hand-off main flag when folding context into the goal for older hosts', async () => {
    await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver: { ...takeOver, goal: 'Ship it today.' },
      context: 'Continue from the saved session.',
      hostSupportsContext: false,
      mode: 'main',
      hostSupportsMainChat: true
    })

    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(bot, {
      chat: 'home',
      takeOver: {
        ...takeOver,
        goal: 'Ship it today.\n\nContinue from the saved session.',
        handOffToMain: true
      }
    })
  })

  it('says the workspace stayed put when the bot refuses a main-chat hand-off', async () => {
    mocks.takeOverWorkspace.mockRejectedValue(new Error('Builder is busy with another takeover.'))

    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      context: 'Continue from the saved session.',
      hostSupportsContext: true,
      mode: 'main',
      hostSupportsMainChat: true
    })

    expect(outcome).toMatchObject({ ok: false, stage: 'notify', placement: 'restored' })
    expect(mocks.restorePlacement).not.toHaveBeenCalled()
    if (outcome.ok) {
      throw new Error('expected a failed hand-over')
    }
    expect(handOffWorkspaceToBotFailureMessage(translate, outcome, 'fix-login', bot)).toBe(
      'Builder is busy with another takeover. fix-login stayed where it was.'
    )
  })

  it('reports a workspace left under the bot when it could not be put back', async () => {
    mocks.takeOverWorkspace.mockRejectedValue(new Error('Builder is busy with another takeover.'))
    mocks.restorePlacement.mockRejectedValue(new Error('Parent changed.'))

    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      hostSupportsContext: true
    })

    expect(outcome).toMatchObject({ ok: false, stage: 'notify', placement: 'left' })
    if (outcome.ok) {
      throw new Error('expected a failed hand-over')
    }
    expect(handOffWorkspaceToBotFailureMessage(translate, outcome, 'fix-login', bot)).toContain(
      'is under Builder now'
    )
  })
})
