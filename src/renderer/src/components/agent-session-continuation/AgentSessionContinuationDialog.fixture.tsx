import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { AgentSessionContinuationRequest } from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { Bot } from '../../../../shared/bot-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { AgentSessionContinuationDialog } from './AgentSessionContinuationDialog'

const repo: Repo = {
  id: 'orca',
  path: '/Users/me/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1
}

const worktree: Worktree = {
  id: 'orca::/Users/me/orca/workspaces/fix-login',
  repoId: repo.id,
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
  lastActivityAt: 1
}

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

const grok: Bot = {
  id: 'bot-main',
  name: 'Grok',
  hostId: 'local',
  folder: 'grok',
  folderWorkspaceId: 'fw-grok',
  agent: 'claude',
  avatar: mascotAvatar('G1'),
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: 'chat-grok',
  createdAt: 1,
  updatedAt: 1
}

const builder: Bot = {
  ...grok,
  id: 'bot-builder',
  name: 'Builder',
  folder: 'builder',
  folderWorkspaceId: 'fw-builder',
  avatar: mascotAvatar('B1'),
  chatSessionId: 'chat-builder'
}

const botHome = makeFolderWorkspace({
  id: 'fw-grok',
  projectGroupId: 'group-grok',
  name: 'main',
  folderPath: '/Users/me/orca/bots/grok'
})

const botMainRequest: AgentSessionContinuationRequest = {
  ...request,
  worktreeId: folderWorkspaceKey(botHome.id),
  workspacePath: botHome.folderPath
}

const stubLocalBots = (): void => {
  stubBots([grok, builder], { 'bot-main': 'Runs the team’s main chat' })
}

async function pickBot(pickRow: boolean): Promise<void> {
  // The dialog portals outside the fixture frame, into document.body.
  const toggle = Array.from(document.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === 'Bot'
  )
  toggle?.click()
  const rowSelector = '[data-slot="radio-group-item"]'
  while (!document.querySelector(rowSelector)) {
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  if (pickRow) {
    document.querySelector<HTMLElement>(rowSelector)?.click()
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
}

export const handoff = defineFixture({
  width: 640,
  store: { repos: [repo], worktreesByRepo: { [repo.id]: [worktree] } },
  render: () => (
    <div className="h-[460px] bg-background">
      <AgentSessionContinuationDialog open request={request} onOpenChange={() => {}} />
    </div>
  )
})

/** Bot target for a git worktree: the controlling bot's main chat is offered beside the agent picker. */
export const botTarget = defineFixture({
  width: 640,
  store: { repos: [repo], worktreesByRepo: { [repo.id]: [worktree] } },
  setup: stubLocalBots,
  interact: () => pickBot(false),
  render: () => (
    <div className="h-[520px] bg-background">
      <AgentSessionContinuationDialog open request={request} onOpenChange={() => {}} />
    </div>
  )
})

/** A bot's home workspace picked for its main chat: hand-off happens in place, with the main note. */
export const botMainChat = defineFixture({
  width: 640,
  store: {
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    folderWorkspaces: [botHome]
  },
  setup: stubLocalBots,
  interact: () => pickBot(true),
  render: () => (
    <div className="h-[520px] bg-background">
      <AgentSessionContinuationDialog open request={botMainRequest} onOpenChange={() => {}} />
    </div>
  )
})
