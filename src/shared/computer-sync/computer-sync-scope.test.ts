import { describe, expect, it } from 'vitest'
import {
  BOT_LOCAL_ONLY_KEYS,
  botHomeSyncKey,
  isSyncableBotHomePath,
  parseBotHomeSyncKey,
  sanitizeBotForSync,
  sanitizeProjectForSync
} from './computer-sync-scope'
import { isSyncableSettingKey, SAFE_SETTING_KEYS } from './computer-sync-settings-scope'
import { stripCredentialsFromUrl } from './computer-sync-credentials'
import type { Bot } from '../bot-types'
import type { Project } from '../project/project-types'

function sampleBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'orca',
    hostId: 'local',
    folder: 'master-2',
    folderWorkspaceId: '22222222-2222-4222-8222-222222222222',
    agent: 'grok',
    avatar: 'mascot:L2',
    avatarColor: '#112233',
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: '33333333-3333-4333-8333-333333333333',
    chatStartedAt: 123,
    chatAgent: 'claude',
    itemsSeen: 12,
    itemsCleared: 4,
    shares: [{ accountId: 'acct_1' }] as Bot['shares'],
    handedPairedWorkspaces: [{ environmentId: 'env_1', worktreeId: 'wt_1' }],
    googleAccounts: ['local@example.com'],
    projectId: 'github:stablyai/orca',
    createdAt: 1000,
    updatedAt: 2000,
    ...overrides
  }
}

describe('computer sync scope', () => {
  it('strips userinfo and secret query parameters from remote URLs', () => {
    const sanitized = stripCredentialsFromUrl(
      'http://lizudan:hunter2@git.induschain.cn/ai/super-cx.git?token=abc&ref=main'
    )
    expect(sanitized).not.toContain('lizudan')
    expect(sanitized).not.toContain('hunter2')
    expect(sanitized).not.toContain('abc')
    expect(sanitized).toContain('git.induschain.cn/ai/super-cx.git')
    expect(sanitized).toContain('ref=main')
  })

  it('strips credentials from scp-style git remotes', () => {
    expect(stripCredentialsFromUrl('tokenuser@github.com:owner/repo.git')).toBe(
      'github.com:owner/repo.git'
    )
  })

  it('syncs only project display metadata, never remotes or local paths', () => {
    const project = {
      id: 'git:git.induschain.cn/ai/super-cx',
      displayName: 'super-cx',
      badgeColor: '#737373',
      kind: 'git',
      shortCode: 'SCX',
      gitRemoteIdentity: {
        canonicalKey: 'git.induschain.cn/ai/super-cx',
        remoteName: 'origin',
        remoteUrl: 'http://lizudan:hunter2@git.induschain.cn/ai/super-cx.git'
      },
      sourceRepoIds: ['local-repo-id'],
      localWindowsRuntimePreference: 'windows',
      createdAt: 1,
      updatedAt: 2
    } as unknown as Project
    const payload = sanitizeProjectForSync(project)
    expect(payload).toEqual({
      id: 'git:git.induschain.cn/ai/super-cx',
      displayName: 'super-cx',
      badgeColor: '#737373',
      shortCode: 'SCX'
    })
    expect(JSON.stringify(payload)).not.toContain('hunter2')
    expect(JSON.stringify(payload)).not.toContain('lizudan')
  })

  it('drops machine-local bot fields and keeps bot identity, avatar and configuration', () => {
    const payload = sanitizeBotForSync(sampleBot())
    expect(payload).not.toBeNull()
    for (const key of BOT_LOCAL_ONLY_KEYS) {
      expect(payload).not.toHaveProperty(key)
    }
    expect(payload).not.toHaveProperty('folder')
    expect(payload).toMatchObject({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'orca',
      agent: 'grok',
      avatar: 'mascot:L2',
      avatarColor: '#112233',
      chatAgent: 'claude',
      projectId: 'github:stablyai/orca'
    })
  })

  it('strips embedded URL credentials from synced bot string fields', () => {
    const payload = sanitizeBotForSync(
      sampleBot({
        avatar: 'https://user:supersecret@cdn.example.com/avatar.png'
      } as Partial<Bot>)
    )
    expect(JSON.stringify(payload)).not.toContain('supersecret')
    expect(payload?.avatar).toContain('cdn.example.com/avatar.png')
  })

  it('accepts only safe allowlisted settings keys', () => {
    for (const key of SAFE_SETTING_KEYS) {
      expect(isSyncableSettingKey(key), key).toBe(true)
    }
    for (const key of [
      'opencodeSessionCookie',
      'agentDefaultEnv',
      'nativeChatShellEnvironmentVariables',
      'claudeManagedAccounts',
      'codexManagedAccounts',
      'devPluginPaths',
      'mobilePairingCustomAddress',
      'workspaceDir',
      'machineName',
      'httpProxyUrl',
      'providerAccountOrder',
      'activeRuntimeEnvironmentId',
      'terminalDefaultShell'
    ]) {
      expect(isSyncableSettingKey(key), key).toBe(false)
    }
    expect(isSyncableSettingKey('botFollowUps')).toBe(true)
    expect(isSyncableSettingKey('nativeChatPermissionMode')).toBe(true)
    expect(isSyncableSettingKey('crossComputerSyncEnabled')).toBe(false)
  })

  it('allows only bot-home Markdown notes and refuses traversal or binary paths', () => {
    for (const path of [
      'SOUL.md',
      'MEMORY.md',
      'memory/skills.md',
      'memory/journal/2026-12-01.md',
      'memory/a/b/c/note.md'
    ]) {
      expect(isSyncableBotHomePath(path), path).toBe(true)
      expect(parseBotHomeSyncKey(botHomeSyncKey('bot-1', path))).toEqual({
        botId: 'bot-1',
        relativePath: path
      })
    }
    for (const path of [
      '',
      '../SOUL.md',
      'memory/../../SOUL.md',
      '/etc/passwd',
      'C:/Users/zero/SOUL.md',
      'C:\\Users\\zero\\SOUL.md',
      'memory\\skills.md',
      'memory/../SOUL.md',
      'memory/image.png',
      'memory/a/b/c/d/too-deep.md',
      '.claude/settings.json',
      'bot.json',
      'AGENTS.md',
      'notes/other.md',
      'memory/skills.md\0.txt'
    ]) {
      expect(isSyncableBotHomePath(path), path).toBe(false)
    }
  })
})
