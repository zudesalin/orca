// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { Bot } from '../../../../shared/bot-types'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const mocks = vi.hoisted(() => ({
  bots: [] as Bot[],
  botsEnabled: true,
  purposes: new Map<string, string>(),
  owner: null as Bot | null,
  worktree: null as Worktree | null,
  agentRows: [] as { agentType: string; rowSource?: string }[],
  settings: {} as Record<string, unknown>,
  storeState: {
    repos: [{ id: 'orca', displayName: 'orca' }],
    runtimeEnvironments: [] as { id: string; name?: string }[]
  },
  hostSupportsContext: true,
  botHostHas: vi.fn(),
  takeOverWorkspace: vi.fn(),
  moveUnderParent: vi.fn(),
  placementOf: vi.fn(),
  restorePlacement: vi.fn(),
  botHomeParentFor: vi.fn(),
  openBotSession: vi.fn(),
  launchAgentSessionContinuation: vi.fn(),
  updateSettings: vi.fn(),
  observation: {
    detection: {
      detectedIds: ['claude'] as string[] | null,
      detectionFailed: false,
      needsServerUpdate: false
    },
    model: {
      state: 'settled' as const,
      rows: [{ agent: 'claude', kind: 'chat' as const }]
    },
    selectionFor: () => ({
      ready: true,
      cli: null,
      choice: { route: 'chat', executionHostId: 'local' }
    })
  }
}))

vi.mock('@/components/agent/AgentLaunchSetupButton', () => ({
  useAgentPickerDraftScope: () => null
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentsOfferedForLaunch: () => ['claude']
}))
vi.mock('@/lib/agent-session/launch/routing/agent-launch-route-input', () => ({
  worktreeLaunchWorkspace: () => ({ kind: 'worktree' })
}))
vi.mock('@/components/agent/AgentLaunchPicker', () => ({
  AgentLaunchPicker: () => null
}))
vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => mocks.observation
}))
vi.mock('@/lib/agent-session/launch/inventory/useAgentDetectionTarget', () => ({
  useAgentDetectionTargetForWorktree: () => null
}))
vi.mock('@/lib/agent-session/launch/continuation/launch-agent-session-continuation', () => ({
  launchAgentSessionContinuation: mocks.launchAgentSessionContinuation
}))
vi.mock('@/lib/agent-catalog/agent-catalog', () => ({
  getAgentCatalog: () => [{ id: 'claude', label: 'Claude' }],
  getAgentLabel: (id: string) => (id === 'claude' ? 'Claude' : id)
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('@/i18n/i18n', () => ({
  i18n: { language: 'en' },
  translate: (_key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? ''))
}))
vi.mock('@/store', () => {
  const useAppStore = (selector: (state: typeof mocks.storeState) => unknown) =>
    selector(mocks.storeState)
  return {
    useAppStore: Object.assign(useAppStore, { getState: () => mocks.storeState })
  }
})
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: () => mocks.settings
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: { updateSettings: mocks.updateSettings }
}))
vi.mock('@/lib/bot-catalog', () => ({
  useBots: () => mocks.bots,
  useBotsEnabled: () => mocks.botsEnabled,
  takeOverWorkspace: mocks.takeOverWorkspace
}))
vi.mock('@/store/workspaces/selection/use-selected-worktree', () => ({
  useWorktreeById: (id: string | null) => (id ? mocks.worktree : null)
}))
vi.mock('@/lib/workspace/ownership/worktree-runtime-owner', () => ({
  getExecutionHostIdForWorktree: () => 'local'
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useAppStoreWithHostStatusesWhen: (_enabled: boolean, _selector: unknown, fallback: unknown) =>
    fallback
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
vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: { hostId: string; id: string }) => `${bot.hostId}:${bot.id}`,
  isSameBot: (a: { hostId: string; id: string }, b: { hostId: string; id: string }) =>
    a.hostId === b.hostId && a.id === b.id
}))
vi.mock('@/lib/bot-host-status', () => ({ botHostHas: mocks.botHostHas }))
vi.mock('@/components/bots/avatars/BotAvatar', () => ({ BotAvatar: () => null }))
vi.mock('@/components/bots/chats/bot-session-open', () => ({
  openBotSession: mocks.openBotSession
}))
vi.mock('@/components/bots/hand-to-bot/hand-to-bot-workspace', () => ({
  botHomeParentFor: mocks.botHomeParentFor,
  moveUnderParent: mocks.moveUnderParent,
  placementOf: mocks.placementOf,
  restorePlacement: mocks.restorePlacement
}))
vi.mock('@/hooks/theme/usePrefersReducedMotion', () => ({
  readPrefersReducedMotion: () => true
}))

import { AgentSessionContinuationDialog } from './AgentSessionContinuationDialog'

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
  }
}

const worktree = makeWorktree()
const home = { id: 'folder:home-reviewer' } as Worktree
const request: AgentSessionContinuationRequest = {
  source: {
    sourceAgent: 'claude',
    capturedText: 'Fixed the login redirect; tests pass except the SSO case.',
    sourceTitle: 'Fix login redirect',
    lastPrompt: 'Make the login redirect keep the return URL.',
    lastAssistantMessage: 'Fixed the login redirect; tests pass except the SSO case.'
  },
  worktreeId: worktree.id,
  workspacePath: worktree.path,
  launchSource: 'sidebar'
}

const builder = makeTestBot({
  id: 'bot-builder',
  name: 'Builder',
  hostId: 'local',
  folderWorkspaceId: 'home-builder',
  createdAt: 2
})
const reviewer = makeTestBot({
  id: 'bot-reviewer',
  name: 'Reviewer',
  hostId: 'local',
  folderWorkspaceId: 'home-reviewer',
  createdAt: 1
})
const remote = makeTestBot({
  id: 'bot-remote',
  name: 'Remote',
  hostId: 'runtime:other' as unknown as Bot['hostId'],
  folderWorkspaceId: 'home-remote',
  createdAt: 3
})

function reset(): void {
  vi.clearAllMocks()
  mocks.bots = [builder, reviewer, remote]
  mocks.botsEnabled = true
  mocks.purposes = new Map([
    ['local:bot-builder', 'Builds features'],
    ['local:bot-reviewer', 'Reviews changes'],
    ['runtime:other:bot-remote', 'Remote bot']
  ])
  mocks.owner = null
  mocks.worktree = worktree
  mocks.agentRows = [
    { agentType: 'claude' },
    { agentType: 'codex' },
    { agentType: 'claude', rowSource: 'subagent' }
  ]
  mocks.settings = { disabledTuiAgents: [], defaultTuiAgent: null }
  mocks.storeState = {
    repos: [{ id: 'orca', displayName: 'orca' }],
    runtimeEnvironments: [{ id: 'env-1', name: 'Studio Mac' }]
  }
  mocks.hostSupportsContext = true
  mocks.botHostHas.mockImplementation(() => mocks.hostSupportsContext)
  mocks.takeOverWorkspace.mockResolvedValue('sess-bot-1')
  mocks.botHomeParentFor.mockReturnValue(home)
  mocks.placementOf.mockReturnValue(null)
  mocks.moveUnderParent.mockResolvedValue(undefined)
  mocks.restorePlacement.mockResolvedValue(undefined)
  mocks.openBotSession.mockReturnValue(undefined)
  mocks.launchAgentSessionContinuation.mockResolvedValue(true)
  mocks.updateSettings.mockResolvedValue(undefined)
}

function renderDialog(handlers?: {
  onOpenChange?: (open: boolean) => void
  onStarted?: () => void
}) {
  return render(
    <AgentSessionContinuationDialog
      open
      request={request}
      onOpenChange={handlers?.onOpenChange ?? (() => {})}
      onStarted={handlers?.onStarted}
    />
  )
}

function chooseBot(botName: string): void {
  fireEvent.click(screen.getByText('Bot'))
  fireEvent.click(screen.getByText(botName))
}

beforeEach(reset)

afterEach(() => {
  cleanup()
})

describe('AgentSessionContinuationDialog bot hand-off', () => {
  it('keeps handing off to an agent as the default', async () => {
    const onOpenChange = vi.fn()
    const onStarted = vi.fn()
    renderDialog({ onOpenChange, onStarted })

    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Hand off to another agent')
    expect(screen.getByRole('radio', { name: 'Agent' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('radio', { name: 'Bot' }).getAttribute('aria-checked')).toBe('false')
    expect(screen.queryByRole('group', { name: 'Bot' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Start session' }))
    await waitFor(() => expect(mocks.launchAgentSessionContinuation).toHaveBeenCalledTimes(1))
    expect(mocks.launchAgentSessionContinuation).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: 'claude',
        worktreeId: worktree.id,
        prompt: expect.stringContaining(
          'Fixed the login redirect; tests pass except the SSO case.'
        ),
        launchSource: 'sidebar'
      })
    )
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(onStarted).toHaveBeenCalledTimes(1)
    expect(mocks.takeOverWorkspace).not.toHaveBeenCalled()
  })

  it('hides the bot target when bots are disabled', async () => {
    mocks.botsEnabled = false
    renderDialog()
    await screen.findByRole('dialog')

    expect(screen.getByText('Hand off to another agent')).toBeTruthy()
    expect(screen.queryByRole('radio', { name: 'Bot' })).toBeNull()
    expect(screen.queryByText('Bot')).toBeNull()
  })

  it('lists bots on the workspace host with purposes, main and current ownership', async () => {
    mocks.owner = builder
    renderDialog()
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByText('Bot'))

    expect(screen.getByText('Hand off to a bot')).toBeTruthy()
    expect(screen.getByRole('group', { name: 'Bot main chat' })).toBeTruthy()
    expect(screen.getByText('Builder')).toBeTruthy()
    expect(screen.getByText('Builds features')).toBeTruthy()
    expect(screen.getByText('Reviews changes')).toBeTruthy()
    expect(screen.queryByText('Remote')).toBeNull()
    expect(screen.queryByText('Remote bot')).toBeNull()
    expect(screen.getAllByText('Has it now')).toHaveLength(1)
    expect(screen.getAllByText('main')).toHaveLength(2)
    expect((screen.getByText('Builder').closest('button') as HTMLButtonElement).disabled).toBe(
      false
    )

    fireEvent.click(screen.getByText('Builder'))
    expect(screen.getByText(/Hands this off to Builder's main chat/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Hand off to main' })).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Hand off to main' }) as HTMLButtonElement).disabled
    ).toBe(false)

    fireEvent.click(screen.getByText('Reviewer'))

    expect(screen.getByText(/Builder has this workspace now/)).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: 'Hand off to bot' }) as HTMLButtonElement).disabled
    ).toBe(false)
  })

  it('moves the workspace to the picked bot and delivers the saved context to its Home chat', async () => {
    const onOpenChange = vi.fn()
    const onStarted = vi.fn()
    renderDialog({ onOpenChange, onStarted })
    await screen.findByRole('dialog')

    chooseBot('Reviewer')
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to bot' }))

    await waitFor(() => expect(mocks.takeOverWorkspace).toHaveBeenCalledTimes(1))
    expect(mocks.moveUnderParent).toHaveBeenCalledWith(worktree, home)
    const [bot, options] = mocks.takeOverWorkspace.mock.calls[0]!
    expect(bot.id).toBe('bot-reviewer')
    expect(options).toEqual({
      chat: 'home',
      takeOver: {
        workspace: { id: worktree.id, name: 'fix-login', project: 'orca' },
        agents: ['Claude', 'Codex'],
        context: expect.stringContaining(
          'Fixed the login redirect; tests pass except the SSO case.'
        )
      }
    })
    expect(mocks.botHostHas).toHaveBeenCalledWith('local', 'bots.take-over-context.v1')
    expect(mocks.botHostHas).toHaveBeenCalledWith('local', 'bots.take-over-main-chat.v1')
    await waitFor(() =>
      expect(mocks.openBotSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'bot-reviewer' }),
        'sess-bot-1'
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  it('shows the reason and puts the workspace back when the bot refuses the hand-over', async () => {
    const onOpenChange = vi.fn()
    mocks.takeOverWorkspace.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'rpc-1',
        ok: false,
        error: { code: 'invalid_argument', message: 'Reviewer is busy with another takeover.' }
      })
    )
    renderDialog({ onOpenChange })
    await screen.findByRole('dialog')

    chooseBot('Reviewer')
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to bot' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      'Reviewer is busy with another takeover. fix-login stayed where it was.'
    )
    expect(mocks.restorePlacement).toHaveBeenCalledWith(
      worktree,
      null,
      folderWorkspaceKey(reviewer.folderWorkspaceId)
    )
    expect(mocks.openBotSession).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('hands the session into the current owner main chat without moving the workspace', async () => {
    mocks.owner = builder
    const onOpenChange = vi.fn()
    const onStarted = vi.fn()
    renderDialog({ onOpenChange, onStarted })
    await screen.findByRole('dialog')

    chooseBot('Builder')
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    await waitFor(() => expect(mocks.takeOverWorkspace).toHaveBeenCalledTimes(1))
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    expect(mocks.botHomeParentFor).not.toHaveBeenCalled()
    expect(mocks.restorePlacement).not.toHaveBeenCalled()
    const [bot, options] = mocks.takeOverWorkspace.mock.calls[0]!
    expect(bot.id).toBe('bot-builder')
    expect(options).toMatchObject({
      chat: 'home',
      takeOver: {
        workspace: { id: worktree.id, name: 'fix-login', project: 'orca' },
        agents: ['Claude', 'Codex'],
        handOffToMain: true,
        context: expect.stringContaining(
          'Fixed the login redirect; tests pass except the SSO case.'
        )
      }
    })
    await waitFor(() =>
      expect(mocks.openBotSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'bot-builder' }),
        'sess-bot-1'
      )
    )
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onStarted).toHaveBeenCalledTimes(1)
  })

  it('offers the bot target on a folder workspace and hands it into the bot main chat in place', async () => {
    mocks.worktree = makeWorktree({
      id: 'folder:home-reviewer::/Users/me/notes',
      repoId: 'folder-workspace:pg-1',
      displayName: 'notes'
    })
    renderDialog()
    await screen.findByRole('dialog')

    fireEvent.click(screen.getByText('Bot'))
    expect(screen.getByText('Hand off to a bot')).toBeTruthy()
    chooseBot('Reviewer')
    expect(screen.getByText(/Hands this off to Reviewer's main chat/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    await waitFor(() => expect(mocks.takeOverWorkspace).toHaveBeenCalledTimes(1))
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    expect(mocks.botHomeParentFor).not.toHaveBeenCalled()
    expect(mocks.takeOverWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'bot-reviewer' }),
      expect.objectContaining({
        chat: 'home',
        takeOver: expect.objectContaining({
          workspace: expect.objectContaining({ id: 'folder:home-reviewer::/Users/me/notes' }),
          handOffToMain: true,
          context: expect.stringContaining('Fixed the login redirect')
        })
      })
    )
    await waitFor(() =>
      expect(mocks.openBotSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'bot-reviewer' }),
        'sess-bot-1'
      )
    )
  })

  it('refuses main-chat hand-off on a host without the capability before moving anything', async () => {
    mocks.owner = builder
    mocks.botHostHas.mockImplementation(
      (_hostId: string, capability: string) => capability === 'bots.take-over-context.v1'
    )
    renderDialog()
    await screen.findByRole('dialog')

    chooseBot('Builder')
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      "Builder can't take a hand-off into its main chat from here. Update Orca on its computer and try again."
    )
    expect(mocks.takeOverWorkspace).not.toHaveBeenCalled()
    expect(mocks.moveUnderParent).not.toHaveBeenCalled()
    expect(mocks.openBotSession).not.toHaveBeenCalled()
  })

  it('says the workspace stayed put when the bot refuses a main-chat hand-off', async () => {
    mocks.owner = builder
    mocks.takeOverWorkspace.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'rpc-main',
        ok: false,
        error: { code: 'invalid_argument', message: 'Builder is busy with another takeover.' }
      })
    )
    renderDialog()
    await screen.findByRole('dialog')

    chooseBot('Builder')
    fireEvent.click(screen.getByRole('button', { name: 'Hand off to main' }))

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe(
      'Builder is busy with another takeover. fix-login stayed where it was.'
    )
    expect(mocks.restorePlacement).not.toHaveBeenCalled()
    expect(mocks.openBotSession).not.toHaveBeenCalled()
  })
})
