import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBotHomeSyncAdapter } from './bot-home-sync-adapter'
import { createBotSyncAdapter } from './bot-sync-adapter'
import { createProjectSyncAdapter } from './project-sync-adapter'
import { createSettingsSyncAdapter } from './settings-sync-adapter'
import { createWorktreeSyncAdapter } from './worktree-sync-adapter'
import { createTestSyncStore, makeTestBot } from './computer-sync-test-fixture'
import { canonicalJson, wireRecordHash } from './sync-record'
import type { StoredSyncRecord } from './sync-state'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import type { Project } from '../../shared/project/project-types'

function record(
  key: string,
  kind: StoredSyncRecord['kind'],
  payload: unknown,
  overrides: Partial<StoredSyncRecord> = {}
): StoredSyncRecord {
  return {
    key,
    kind,
    version: { t: 10, c: 0, d: 'dev-a' },
    hash: wireRecordHash({ key, kind, payload }),
    payload,
    changeSeq: 1,
    originDeviceId: 'dev-a',
    localPresent: false,
    pendingApply: true,
    updatedAt: 10,
    ...overrides
  }
}

describe('bot sync adapter', () => {
  it('copies bot definition, avatar and configuration and recreates the home locally', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-bots-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const botsRootA = join(dir, 'bots-a')
      const botsRootB = join(dir, 'bots-b')
      await mkdir(botsRootA, { recursive: true })
      await mkdir(botsRootB, { recursive: true })
      const bot = makeTestBot({
        name: 'Orca Helper',
        avatar: 'mascot:L2',
        avatarColor: '#112233',
        projectId: 'project-1',
        agent: 'codex'
      })
      storeA.botList.push(bot)
      const adapterA = createBotSyncAdapter({ store: storeA.store, botsRoot: () => botsRootA })
      const adapterB = createBotSyncAdapter({ store: storeB.store, botsRoot: () => botsRootB })
      const snapshotA = await adapterA.snapshot()
      expect(snapshotA).toHaveLength(1)
      const payloadA = snapshotA[0]?.payload as Record<string, unknown>
      expect(payloadA).not.toHaveProperty('chatSessionId')
      expect(payloadA).not.toHaveProperty('itemsSeen')
      expect(payloadA).not.toHaveProperty('folderWorkspaceId')

      const applied = await adapterB.apply(record(snapshotA[0]!.key, 'bot', payloadA))
      expect(applied).toBe('applied')
      expect(storeB.botList).toHaveLength(1)
      const copied = storeB.botList[0]!
      expect(copied).toMatchObject({
        id: bot.id,
        name: 'Orca Helper',
        avatar: 'mascot:L2',
        avatarColor: '#112233',
        agent: 'codex',
        projectId: 'project-1',
        hostId: 'local'
      })
      expect(copied.folderWorkspaceId).not.toBe(bot.folderWorkspaceId)
      expect(storeB.folderWorkspaces.some((ws) => ws.id === copied.folderWorkspaceId)).toBe(true)
      expect(copied.chatSessionId).toBeNull()

      const homeB = join(botsRootB, copied.folder)
      expect(await readFile(join(homeB, 'bot.json'), 'utf8')).toContain(bot.id)
      expect(existsSync(join(homeB, 'AGENTS.md'))).toBe(true)
      expect(existsSync(join(homeB, 'CLAUDE.md'))).toBe(true)

      const snapshotB = await adapterB.snapshot()
      expect(canonicalJson(snapshotB[0]?.payload)).toBe(canonicalJson(payloadA))

      const removed = await adapterB.apply(
        record(snapshotA[0]!.key, 'bot', undefined, { deleted: true, payload: undefined })
      )
      expect(removed).toBe('removed')
      expect(storeB.botList).toHaveLength(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('picks a free home folder when the remote folder name is already another bot home', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-bots-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const botsRootA = join(dir, 'bots-a')
      const botsRootB = join(dir, 'bots-b')
      await mkdir(join(botsRootB, 'new-bot'), { recursive: true })
      await writeFile(
        join(botsRootB, 'new-bot', 'bot.json'),
        JSON.stringify({ id: 'some-other-bot' })
      )
      const bot = makeTestBot({ id: 'bot-new', name: 'New Bot', folder: 'remote-name' })
      storeA.botList.push(bot)
      const adapterA = createBotSyncAdapter({ store: storeA.store, botsRoot: () => botsRootA })
      const adapterB = createBotSyncAdapter({ store: storeB.store, botsRoot: () => botsRootB })
      const snapshot = await adapterA.snapshot()
      expect(await adapterB.apply(record(snapshot[0]!.key, 'bot', snapshot[0]!.payload))).toBe(
        'applied'
      )
      const copied = storeB.botList.find((entry) => entry.id === 'bot-new')
      expect(copied?.folder).toBe('new-bot-2')
      expect(existsSync(join(botsRootB, 'new-bot-2', 'bot.json'))).toBe(true)
      // The other bot's home is untouched.
      expect(await readFile(join(botsRootB, 'new-bot', 'bot.json'), 'utf8')).toContain(
        'some-other-bot'
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('bot home sync adapter', () => {
  it('syncs only SOUL.md, MEMORY.md and memory Markdown, skipping generated, binary and oversized files', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-home-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const bot = makeTestBot({ id: 'bot-home', folder: 'home-bot' })
      storeA.botList.push(bot)
      storeB.botList.push(bot)
      const botsRootA = join(dir, 'bots-a')
      const botsRootB = join(dir, 'bots-b')
      const homeA = join(botsRootA, bot.folder)
      await mkdir(join(homeA, 'memory', 'journal'), { recursive: true })
      await writeFile(join(homeA, 'SOUL.md'), '# Soul of A')
      await writeFile(join(homeA, 'MEMORY.md'), '# Memory of A')
      await writeFile(join(homeA, 'AGENTS.md'), 'generated')
      await writeFile(join(homeA, 'bot.json'), '{"id":"bot-home"}')
      await writeFile(join(homeA, 'memory', 'notes.md'), 'notes')
      await writeFile(join(homeA, 'memory', 'journal', 'day.md'), 'journal')
      await writeFile(join(homeA, 'memory', 'image.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
      await writeFile(join(homeA, 'memory', 'huge.md'), 'x'.repeat(300 * 1024))

      const adapterA = createBotHomeSyncAdapter({
        store: storeA.store,
        botsRoot: () => botsRootA
      })
      const adapterB = createBotHomeSyncAdapter({
        store: storeB.store,
        botsRoot: () => botsRootB
      })
      const snapshotA = await adapterA.snapshot()
      const keys = snapshotA.map((entry) => entry.key).sort()
      expect(keys).toEqual([
        'bot-home:bot-home:MEMORY.md',
        'bot-home:bot-home:SOUL.md',
        'bot-home:bot-home:memory/journal/day.md',
        'bot-home:bot-home:memory/notes.md'
      ])
      for (const entry of snapshotA) {
        expect(await adapterB.apply(record(entry.key, 'bot-home', entry.payload))).toBe('applied')
      }
      const homeB = join(botsRootB, bot.folder)
      expect(await readFile(join(homeB, 'SOUL.md'), 'utf8')).toBe('# Soul of A')
      expect(await readFile(join(homeB, 'MEMORY.md'), 'utf8')).toBe('# Memory of A')
      expect(await readFile(join(homeB, 'memory', 'notes.md'), 'utf8')).toBe('notes')
      expect(await readFile(join(homeB, 'memory', 'journal', 'day.md'), 'utf8')).toBe('journal')
      expect(existsSync(join(homeB, 'AGENTS.md'))).toBe(false)
      expect(existsSync(join(homeB, 'bot.json'))).toBe(false)
      expect(existsSync(join(homeB, 'memory', 'image.png'))).toBe(false)
      expect(existsSync(join(homeB, 'memory', 'huge.md'))).toBe(false)

      // Traversal and generated paths are refused even if they arrive on the wire.
      for (const key of [
        'bot-home:bot-home:../escape.md',
        'bot-home:bot-home:memory/../../escape.md',
        'bot-home:bot-home:AGENTS.md',
        'bot-home:bot-home:bot.json'
      ]) {
        expect(await adapterB.apply(record(key, 'bot-home', { text: 'evil' }))).toBe('skipped')
      }
      expect(existsSync(join(botsRootB, 'escape.md'))).toBe(false)
      expect(existsSync(join(homeB, 'AGENTS.md'))).toBe(false)

      const removed = await adapterB.apply(
        record('bot-home:bot-home:MEMORY.md', 'bot-home', undefined, {
          deleted: true,
          payload: undefined
        })
      )
      expect(removed).toBe('removed')
      expect(existsSync(join(homeB, 'MEMORY.md'))).toBe(false)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('returns unmapped until the bot exists locally', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-home-'))
    try {
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const adapterB = createBotHomeSyncAdapter({
        store: storeB.store,
        botsRoot: () => join(dir, 'bots-b')
      })
      expect(
        await adapterB.apply(record('bot-home:missing:SOUL.md', 'bot-home', { text: '# x' }))
      ).toBe('unmapped')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('settings, project and worktree sync adapters', () => {
  it('syncs only allowlisted settings and never credentials or machine fields', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-settings-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      Object.assign(storeA.settings, {
        theme: 'dark',
        terminalFontSize: 16,
        machineName: 'Laptop A',
        httpProxyUrl: 'http://user:secret@proxy:8080',
        agentDefaultEnv: { OPENAI_API_KEY: 'sk-secret' },
        crossComputerSyncEnabled: true
      })
      const adapterA = createSettingsSyncAdapter(storeA.store)
      const adapterB = createSettingsSyncAdapter(storeB.store)
      const snapshotA = await adapterA.snapshot()
      const keys = snapshotA.map((entry) => entry.key)
      expect(keys).toContain('setting:theme')
      expect(keys).toContain('setting:terminalFontSize')
      for (const forbidden of [
        'setting:machineName',
        'setting:httpProxyUrl',
        'setting:agentDefaultEnv',
        'setting:crossComputerSyncEnabled'
      ]) {
        expect(keys).not.toContain(forbidden)
      }
      expect(JSON.stringify(snapshotA)).not.toContain('secret')

      for (const entry of snapshotA) {
        expect(await adapterB.apply(record(entry.key, 'setting', entry.payload))).toBe('applied')
      }
      expect(storeB.settings.theme).toBe('dark')
      expect(storeB.settings.terminalFontSize).toBe(16)
      expect(storeB.settings.machineName).toBeUndefined()

      expect(
        await adapterB.apply(
          record('setting:theme', 'setting', undefined, { deleted: true, payload: undefined })
        )
      ).toBe('skipped')
      expect(storeB.settings.theme).toBe('dark')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('syncs project display metadata by id and leaves missing projects unmapped', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-projects-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const project = {
        id: 'git:example/remote',
        displayName: 'Remote Project',
        badgeColor: '#737373',
        shortCode: 'RMT',
        kind: 'git',
        gitRemoteIdentity: {
          canonicalKey: 'example/remote',
          remoteName: 'origin',
          remoteUrl: 'https://user:secret@example.test/remote.git'
        },
        sourceRepoIds: [],
        createdAt: 1,
        updatedAt: 2
      } as unknown as Project
      storeA.projectList.push(project)
      storeB.projectList.push({ ...project, displayName: 'Local Name' })
      const adapterA = createProjectSyncAdapter(storeA.store)
      const adapterB = createProjectSyncAdapter(storeB.store)
      const snapshotA = await adapterA.snapshot()
      expect(JSON.stringify(snapshotA)).not.toContain('secret')
      expect(snapshotA[0]?.payload).toMatchObject({
        id: 'git:example/remote',
        displayName: 'Remote Project',
        shortCode: 'RMT'
      })
      expect(
        await adapterB.apply(record(snapshotA[0]!.key, 'project', snapshotA[0]!.payload))
      ).toBe('applied')
      expect(storeB.projectList[0]?.displayName).toBe('Remote Project')
      expect(storeB.projectList[0]?.shortCode).toBe('RMT')

      expect(
        await adapterB.apply(record('project:missing', 'project', snapshotA[0]!.payload))
      ).toBe('unmapped')
      expect(
        await adapterB.apply(
          record('project:git:example/remote', 'project', undefined, {
            deleted: true,
            payload: undefined
          })
        )
      ).toBe('skipped')
      expect(storeB.projectList).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('maps workspace metadata by instance id across different absolute paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sync-worktrees-'))
    try {
      const storeA = createTestSyncStore(join(dir, 'profile-a'))
      const storeB = createTestSyncStore(join(dir, 'profile-b'))
      const baseMeta: WorktreeMeta = {
        instanceId: 'instance-1',
        displayName: 'Old name',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0
      }
      storeA.worktreeMeta['repo-a::C:\\src\\a\\tree'] = {
        ...baseMeta,
        displayName: 'Named on A',
        comment: 'Look here',
        isPinned: true,
        linkedIssue: 42,
        sortOrder: 10
      }
      storeB.worktreeMeta['repo-b::D:\\work\\b\\tree'] = {
        ...baseMeta,
        displayName: 'Old name',
        isArchived: true
      }
      const adapterA = createWorktreeSyncAdapter(storeA.store)
      const adapterB = createWorktreeSyncAdapter(storeB.store)
      const snapshotA = await adapterA.snapshot()
      expect(snapshotA).toHaveLength(1)
      expect(snapshotA[0]?.key).toBe('worktree:instance-1')
      expect(snapshotA[0]?.payload).not.toHaveProperty('instanceId', undefined)
      const payload = snapshotA[0]?.payload as Record<string, unknown>
      expect(payload).not.toHaveProperty('isArchived')
      expect(JSON.stringify(snapshotA)).not.toContain('C:\\\\src')

      expect(await adapterB.apply(record(snapshotA[0]!.key, 'worktree', payload))).toBe('applied')
      const updated = storeB.worktreeMeta['repo-b::D:\\work\\b\\tree']
      expect(updated?.displayName).toBe('Named on A')
      expect(updated?.comment).toBe('Look here')
      expect(updated?.isPinned).toBe(true)
      expect(updated?.linkedIssue).toBe(42)
      // Local-only archive state stays as it was on B.
      expect(updated?.isArchived).toBe(true)

      expect(await adapterB.apply(record('worktree:missing', 'worktree', payload))).toBe('unmapped')
      expect(
        await adapterB.apply(
          record('worktree:instance-1', 'worktree', undefined, {
            deleted: true,
            payload: undefined
          })
        )
      ).toBe('skipped')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
