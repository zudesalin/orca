// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { HandToBotRequest } from './hand-to-bot-open'

const mocks = vi.hoisted(() => ({
  bots: [] as Bot[],
  owner: null as Bot | null,
  agentRows: [{ agentType: 'claude' }],
  purposes: new Map<string, string>(),
  storeState: { repos: [{ id: 'orca', displayName: 'orca' }] },
  openBotSession: vi.fn(),
  handOffWorkspaceToBot: vi.fn(),
  botHostHas: vi.fn(),
  closeHandToBot: vi.fn()
}))

vi.mock('@/components/bots/avatars/BotAvatar', () => ({ BotAvatar: () => null }))
vi.mock('@/components/bots/BotPickAvatar', () => ({ BotPickAvatar: () => null }))
vi.mock('@/components/bots/create/NewBotDialog', () => ({ NewBotDialog: () => null }))
vi.mock('@/components/bots/create/BotCreateButton', () => ({
  BotCreateButton: ({ busy: _busy, ...props }: ComponentProps<'button'> & { busy?: boolean }) => (
    <button {...props} />
  )
}))
vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => mocks.bots,
  takeOverWorkspace: vi.fn()
}))
vi.mock('@/store', () => {
  const useAppStore = (
    selector: (state: typeof mocks.storeState | { repos: unknown[] }) => unknown
  ) => selector(mocks.storeState)
  return {
    useAppStore: Object.assign(useAppStore, {
      getState: () => mocks.storeState,
      subscribe: () => () => {}
    })
  }
})
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStoreWithHostStatuses: () => []
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getExecutionHostIdForWorktree: () => 'local'
}))
vi.mock('@/components/sidebar/workspace-card/activity/useWorktreeAgentRows', () => ({
  useWorktreeAgentRows: () => mocks.agentRows
}))
vi.mock('@/components/bots/create/use-bot-purposes', () => ({
  useBotPurposes: () => mocks.purposes
}))
vi.mock('@/components/bots/workspaces/use-worktree-bot', () => ({
  botOfFolders: () => mocks.owner,
  selectFolderAncestors: () => []
}))
vi.mock('@/components/bots/chats/bot-session-open', () => ({
  openBotSession: mocks.openBotSession
}))
vi.mock('@/lib/bot-host-status', () => ({ botHostHas: mocks.botHostHas }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? key))
}))
vi.mock('./hand-to-bot-open', () => ({
  closeHandToBot: mocks.closeHandToBot
}))
vi.mock('./hand-off-workspace', () => ({
  handOffWorkspaceToBot: mocks.handOffWorkspaceToBot,
  handOffWorkspaceToBotFailureMessage: (
    _t: unknown,
    outcome: { stage: string },
    _name: string,
    bot: Bot
  ) => `${bot.name}: ${outcome.stage}`
}))

import { HandToBotFlow } from './HandToBotFlow'

const owner = makeTestBot({ id: 'bot-o', name: 'Owner', folderWorkspaceId: 'home-o', createdAt: 1 })
const other = makeTestBot({
  id: 'bot-r',
  name: 'Reviewer',
  folderWorkspaceId: 'home-r',
  createdAt: 2
})

function makeWorktree(overrides: Partial<Worktree> = {}): Worktree {
  return {
    id: 'orca::/Users/me/orca/workspaces/fix-login',
    repoId: 'orca',
    path: '/Users/me/orca/workspaces/fix-login',
    displayName: 'fix-login',
    branch: 'fix-login',
    head: 'abc123',
    isBare: false,
    isMainWorktree: false,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    ...overrides
  } as Worktree
}

function renderFlow(request: HandToBotRequest): void {
  render(<HandToBotFlow request={request} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.bots = [owner, other]
  mocks.owner = owner
  mocks.purposes = new Map([
    ['local:bot-o', 'Owns it'],
    ['local:bot-r', 'Reviews changes']
  ])
  mocks.botHostHas.mockReturnValue(true)
  mocks.handOffWorkspaceToBot.mockImplementation(
    async (args: { mode?: string; hostSupportsMainChat?: boolean }) =>
      args.mode === 'main' && args.hostSupportsMainChat === false
        ? { ok: false, stage: 'unsupported' }
        : { ok: true, sessionId: 'sess-main' }
  )
})

afterEach(() => cleanup())

describe('HandToBotFlow main chat hand-off', () => {
  it('lets the owner bot be picked for its main chat on a git worktree and sends the worker there', async () => {
    const worktree = makeWorktree()
    renderFlow({
      worktree,
      key: 1,
      worker: { dispatchId: 'dispatch-1', title: 'Fix login', branch: 'fix/login' }
    })

    expect(screen.getAllByText('main')).toHaveLength(2)
    expect(screen.getByText('Has it now')).toBeTruthy()
    expect((screen.getByText('Owner').closest('button') as HTMLButtonElement).disabled).toBe(false)

    fireEvent.click(screen.getByText('Owner'))
    expect(screen.getByText(/Hands this off to Owner's main chat/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    await waitFor(() => expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledTimes(1))
    expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledWith(
      expect.objectContaining({
        worktree,
        bot: owner,
        hostSupportsContext: false,
        mode: 'main',
        hostSupportsMainChat: true,
        takeOver: expect.objectContaining({
          agents: ['Claude'],
          worker: expect.objectContaining({
            dispatchId: 'dispatch-1',
            title: 'Fix login',
            branch: 'fix/login'
          })
        })
      })
    )
    await waitFor(() => expect(mocks.openBotSession).toHaveBeenCalledWith(owner, 'sess-main'))
    expect(mocks.closeHandToBot).toHaveBeenCalled()
  })

  it('keeps moving a git worktree to a different bot', async () => {
    const worktree = makeWorktree()
    renderFlow({ worktree, key: 1 })

    fireEvent.click(screen.getByText('Reviewer'))
    expect(screen.getByText(/Owner has this workspace now/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Move to Reviewer' }))

    await waitFor(() => expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledTimes(1))
    expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledWith(
      expect.objectContaining({ bot: other, mode: 'move', hostSupportsMainChat: true })
    )
  })

  it('hands a folder workspace into the picked bot main chat in place', async () => {
    const worktree = makeWorktree({
      id: 'folder:home-o::/Users/me/notes',
      repoId: 'folder-workspace:pg-1',
      displayName: 'notes'
    })
    renderFlow({ worktree, key: 1 })

    fireEvent.click(screen.getByText('Owner'))
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    await waitFor(() => expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledTimes(1))
    expect(mocks.handOffWorkspaceToBot).toHaveBeenCalledWith(
      expect.objectContaining({ worktree, bot: owner, mode: 'main', hostSupportsMainChat: true })
    )
  })

  it('shows the unsupported reason and stays open when the host lacks main-chat hand-off', async () => {
    mocks.botHostHas.mockReturnValue(false)
    renderFlow({ worktree: makeWorktree(), key: 1 })

    fireEvent.click(screen.getByText('Owner'))
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Owner: unsupported')
    expect(mocks.openBotSession).not.toHaveBeenCalled()
    expect(mocks.closeHandToBot).not.toHaveBeenCalled()
  })
})
