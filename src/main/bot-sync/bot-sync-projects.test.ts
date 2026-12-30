import { afterEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { openJournalDomainDatabase } from '../native-chat/agent-session-journal/database/journal-domain-database'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  BOT_SYNC_PAYLOAD_CHUNK_BASE64_MAX,
  BOT_SYNC_PAYLOAD_CHUNK_BYTES,
  BOT_SYNC_PACKAGE_BEGIN_METHOD,
  BOT_SYNC_PACKAGE_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD,
  BOT_SYNC_PROJECT_BEGIN_METHOD,
  BOT_SYNC_PROJECT_CHUNK_BASE64_MAX,
  BOT_SYNC_PROJECT_CHUNK_BYTES,
  BOT_SYNC_PROJECT_CHUNK_METHOD,
  BOT_SYNC_PROJECT_FILES_METHOD,
  BOT_SYNC_PROTOCOL_VERSION,
  BotSyncProjectBeginChunkParams,
  BotSyncProjectBeginParams,
  BotSyncProjectChunkParams,
  BotSyncProjectFilesParams,
  emptyBotSyncStats
} from '../../shared/computer-sync/bot-sync-protocol'
import { PAIRED_REQUEST_PARAMS_MAX_BYTES } from '../../shared/remote-runtime/paired-request-budget'
import { REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES } from '../../shared/remote-runtime/remote-runtime-memory-limits'
import {
  createTestSyncStore,
  makeTestBot,
  type TestSyncStore
} from '../computer-sync/computer-sync-test-fixture'
import {
  applyRuntimeBotSyncProjectBegin,
  applyRuntimeBotSyncProjectChunk,
  applyRuntimeBotSyncProjectFiles,
  getBotSyncTargetInfoFromEnv,
  pushBotSyncFromEnv
} from './bot-sync-runtime'
import { collectBotSyncProjects, type BotSyncSourceProjectFile } from './bot-sync-projects'
import { syncProjectFiles } from './bot-sync-projects-upload'
import { sendBotSyncProjectBegin } from './bot-sync-chunked-upload'
import { readBotSyncTargetInfo } from './bot-sync-projects-target'
import { projectRequest, wireProjectSync } from './bot-sync-projects-test-harness'
import type { Project } from '../../shared/project/project-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-sync-projects-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function writeFileAt(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
}

function seedSession(dbFile: string, sessionId: string, workspaceId: string): void {
  mkdirSync(dirname(dbFile), { recursive: true })
  const { db } = openJournalDomainDatabase(dbFile)
  try {
    db.prepare('INSERT INTO agent_session_records (session_id, record_json) VALUES (?, ?)').run(
      sessionId,
      JSON.stringify({
        schemaVersion: 2,
        sessionId,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId,
          workspaceKind: 'folder'
        },
        provider: 'grok',
        conversationName: 'Chat',
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000
      })
    )
    db.prepare(
      `INSERT INTO journal_chat_state
         (session_id, workspace_id, epoch, last_sequence, retained_sequence, last_activity_at)
       VALUES (?, ?, 'epoch-a', 1, 1, ?)`
    ).run(sessionId, workspaceId, 1_700_000_000_000)
    db.prepare(
      `INSERT INTO journal_items
         (session_id, epoch, item_id, ordinal, revision, sequence, sequence_index, owner_fence,
          kind, message_role, hidden, root, payload_json)
       VALUES (?, 'epoch-a', ?, 1, 1, 1, 0, 1, 'message', 'user', 0, 1, ?)`
    ).run(
      sessionId,
      `${sessionId}-item-0`,
      JSON.stringify({
        itemId: `${sessionId}-item-0`,
        sequence: 1,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello' }] }
      })
    )
  } finally {
    db.close()
  }
}

const README_TEXT = '# repo\n'
const HEAD_TEXT = 'ref: refs/heads/main\n'
const APP_TEXT = 'export const x = 1\n'
const PLAN_TEXT = 'plan\n'
const BOT_FILES_BYTES =
  Buffer.byteLength(README_TEXT) +
  Buffer.byteLength(HEAD_TEXT) +
  Buffer.byteLength(APP_TEXT) +
  Buffer.byteLength(PLAN_TEXT)
const BIG_FILE_BYTES = 900 * 1024

type ProjectFixture = {
  root: string
  sourceDir: string
  targetDir: string
  targetRoot: string
  defaultRoot: string
  sourceStore: TestSyncStore
  targetStore: TestSyncStore
  repoDir: string
  wsDir: string
  homeDir: string
  bigBlob: Buffer
}

function makeProjectFixture(options: { bigFileBytes?: number } = {}): ProjectFixture {
  const root = makeRoot()
  const sourceDir = join(root, 'source')
  const targetDir = join(root, 'target')
  const targetRoot = join(root, 'target-root')
  const defaultRoot = join(root, 'default-root')
  mkdirSync(sourceDir, { recursive: true })
  mkdirSync(targetDir, { recursive: true })
  const sourceStore = createTestSyncStore(sourceDir)
  const targetStore = createTestSyncStore(targetDir)
  const repoDir = join(sourceDir, 'repo-src')
  const wsDir = join(sourceDir, 'ws-src')
  const homeDir = join(sourceDir, 'bots', 'strategy')
  writeFileAt(join(repoDir, 'README.md'), README_TEXT)
  writeFileAt(join(repoDir, '.git', 'HEAD'), HEAD_TEXT)
  writeFileAt(join(repoDir, 'src', 'app.ts'), APP_TEXT)
  writeFileAt(join(wsDir, 'notes', 'plan.md'), PLAN_TEXT)
  const bigBlob = Buffer.alloc(options.bigFileBytes ?? 0, 7)
  if (bigBlob.length > 0) {
    writeFileAt(join(wsDir, 'blob.bin'), bigBlob)
  }
  writeFileAt(join(homeDir, 'SOUL.md'), 'source soul')

  sourceStore.store.saveBot(
    makeTestBot({
      id: 'source-bot',
      name: 'Strategy',
      folder: 'strategy',
      folderWorkspaceId: 'fw-home',
      projectId: 'proj-src'
    })
  )
  sourceStore.projectGroups.push({
    id: 'grp-src',
    name: 'Bot workspaces',
    parentPath: null,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual',
    tabOrder: 0,
    isCollapsed: false,
    color: null,
    createdAt: 1,
    updatedAt: 1
  } as unknown as ProjectGroup)
  sourceStore.projectList.push({
    id: 'proj-src',
    displayName: 'Repo Src',
    badgeColor: '#112233',
    sourceRepoIds: ['repo-src'],
    createdAt: 1,
    updatedAt: 1
  } as unknown as Project)
  sourceStore.repoList.push({
    id: 'repo-src',
    path: repoDir,
    displayName: 'Repo Src',
    badgeColor: '#112233',
    addedAt: 1,
    kind: 'git',
    connectionId: null,
    executionHostId: 'local'
  } as Repo)
  sourceStore.folderWorkspaces.push(
    {
      id: 'fw-home',
      projectGroupId: 'grp-src',
      name: 'Strategy',
      folderPath: homeDir,
      connectionId: null,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1,
      botOwner: { installationId: 'src-install', botId: 'source-bot', how: 'created' }
    } as unknown as FolderWorkspace,
    {
      id: 'ws-src',
      projectGroupId: 'grp-src',
      name: 'Research',
      folderPath: wsDir,
      connectionId: null,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 1,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1,
      botOwner: { installationId: 'src-install', botId: 'source-bot', how: 'created' }
    } as unknown as FolderWorkspace
  )
  seedSession(join(sourceDir, 'agent-session-domain.db'), 's1', folderWorkspaceKey('fw-home'))

  return {
    root,
    sourceDir,
    targetDir,
    targetRoot,
    defaultRoot,
    sourceStore,
    targetStore,
    repoDir,
    wsDir,
    homeDir,
    bigBlob
  }
}

describe('bot sync projects', () => {
  it('previews and creates a new target bot with its projects, workspaces, files and conversations', async () => {
    const fx = makeProjectFixture()
    const { env, calls } = wireProjectSync(fx)
    const request = projectRequest({ targetDir: fx.targetRoot })
    const manifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    expect(manifest.entries.map((entry) => entry.kind)).toEqual(['project', 'workspace'])

    const preview = await pushBotSyncFromEnv(env, request, true)
    expect(preview.dryRun).toBe(true)
    expect(preview.target).toEqual({ botId: 'new-bot-1', botName: 'Strategy', created: true })
    expect(preview.projectRoot).toBe(fx.targetRoot)
    expect(preview.stats.projects).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.workspaces).toEqual({ added: 1, skipped: 0 })
    expect(preview.stats.projectFiles).toEqual({ added: 4, skipped: 0 })
    expect(preview.stats.projectBytes).toEqual({ added: BOT_FILES_BYTES, skipped: 0 })
    expect(preview.stats.sessions).toEqual({ added: 1, skipped: 0 })
    expect(fx.targetStore.botList).toEqual([])
    expect(fx.targetStore.repoList).toEqual([])
    expect(fx.targetStore.folderWorkspaces).toEqual([])
    expect(existsSync(fx.targetRoot)).toBe(false)
    const methodNames = calls.map((call) => call.method)
    expect(methodNames.filter((method) => method !== BOT_SYNC_PACKAGE_CHUNK_METHOD)).toEqual([
      BOT_SYNC_PROJECT_BEGIN_METHOD,
      BOT_SYNC_PACKAGE_BEGIN_METHOD,
      BOT_SYNC_PROJECT_FILES_METHOD
    ])
    expect(methodNames).toContain(BOT_SYNC_PACKAGE_CHUNK_METHOD)

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.dryRun).toBe(false)
    expect(pushed.target).toEqual({ botId: 'new-bot-1', botName: 'Strategy', created: true })
    expect(pushed.projectRoot).toBe(fx.targetRoot)
    expect(pushed.stats.projects).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.workspaces).toEqual({ added: 1, skipped: 0 })
    expect(pushed.stats.projectFiles).toEqual({ added: 4, skipped: 0 })
    expect(pushed.stats.projectBytes).toEqual({ added: BOT_FILES_BYTES, skipped: 0 })

    const created = fx.targetStore.store.getBots().find((bot) => bot.id === 'new-bot-1')
    expect(created).toMatchObject({ name: 'Strategy', hostId: 'local' })
    const targetRepo = fx.targetStore.repoList[0]
    const projectEntry = manifest.entries.find((entry) => entry.kind === 'project')!
    const workspaceEntry = manifest.entries.find((entry) => entry.kind === 'workspace')!
    expect(targetRepo).toMatchObject({
      id: 'repo-src',
      path: join(fx.targetRoot, projectEntry.relativeDir),
      displayName: 'Repo Src',
      kind: 'git',
      executionHostId: 'local'
    })
    expect(
      fx.targetStore.projectList.some((project) => project.sourceRepoIds.includes('repo-src'))
    ).toBe(true)
    const targetProject = fx.targetStore.projectList.find((project) =>
      project.sourceRepoIds.includes('repo-src')
    )!
    expect(created?.projectId).toBe(targetProject.id)
    expect(
      fx.targetStore.projectHostSetups.some(
        (setup) => setup.repoId === 'repo-src' && setup.path === targetRepo?.path
      )
    ).toBe(true)

    const targetWorkspace = fx.targetStore.folderWorkspaces.find(
      (workspace) => workspace.folderPath === join(fx.targetRoot, workspaceEntry.relativeDir)
    )
    expect(targetWorkspace).toMatchObject({
      id: 'ws-src',
      name: 'Research',
      botOwner: { botId: 'new-bot-1', how: 'created' }
    })
    expect(fx.targetStore.folderWorkspaces.some((workspace) => workspace.id === 'fw-home')).toBe(
      false
    )

    expect(readFileSync(join(targetRepo!.path, 'README.md'), 'utf8')).toBe(README_TEXT)
    expect(readFileSync(join(targetRepo!.path, '.git', 'HEAD'), 'utf8')).toBe(HEAD_TEXT)
    expect(readFileSync(join(targetRepo!.path, 'src', 'app.ts'), 'utf8')).toBe(APP_TEXT)
    expect(readFileSync(join(targetWorkspace!.folderPath, 'notes', 'plan.md'), 'utf8')).toBe(
      PLAN_TEXT
    )
    expect(readFileSync(join(fx.targetDir, 'bots', created!.folder, 'SOUL.md'), 'utf8')).toBe(
      'source soul'
    )
    const { db } = openJournalDomainDatabase(join(fx.targetDir, 'agent-session-domain.db'))
    try {
      expect(
        db.prepare('SELECT workspace_id FROM journal_chat_state WHERE session_id = ?').get('s1')
      ).toEqual({ workspace_id: folderWorkspaceKey(created!.folderWorkspaceId) })
    } finally {
      db.close()
    }
  })

  it('keeps replaying idempotently and never overwrites or deletes target project files', async () => {
    const fx = makeProjectFixture()
    const { env } = wireProjectSync(fx)
    const request = projectRequest({ targetDir: fx.targetRoot })
    await pushBotSyncFromEnv(env, request, false)
    const targetRepoPath = fx.targetStore.repoList[0]!.path
    const targetWsPath = fx.targetStore.folderWorkspaces.find(
      (ws) => ws.id === 'ws-src'
    )!.folderPath

    const replayPreview = await pushBotSyncFromEnv(env, request, true)
    expect(replayPreview.target.created).toBe(false)
    expect(replayPreview.stats.projects).toEqual({ added: 0, skipped: 1 })
    expect(replayPreview.stats.workspaces).toEqual({ added: 0, skipped: 1 })
    expect(replayPreview.stats.projectFiles).toEqual({ added: 0, skipped: 4 })
    expect(replayPreview.stats.projectBytes).toEqual({ added: 0, skipped: BOT_FILES_BYTES })
    expect(replayPreview.stats.sessions).toEqual({ added: 0, skipped: 1 })
    expect(replayPreview.conflicts).toEqual(
      expect.arrayContaining([
        'project:Repo Src (kept existing)',
        'workspace:Research (kept existing)'
      ])
    )
    expect(
      replayPreview.conflicts.some((entry) => entry.includes('README.md (kept existing)'))
    ).toBe(true)

    writeFileAt(join(fx.repoDir, 'README.md'), '# changed source\n')
    writeFileAt(join(fx.repoDir, 'CHANGELOG.md'), 'new file\n')
    rmSync(join(fx.repoDir, 'src', 'app.ts'))

    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.target.created).toBe(false)
    expect(replay.stats.projects).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.workspaces).toEqual({ added: 0, skipped: 1 })
    expect(replay.stats.projectFiles).toEqual({ added: 1, skipped: 3 })
    expect(replay.stats.projectBytes).toEqual({
      added: Buffer.byteLength('new file\n'),
      skipped:
        Buffer.byteLength('# changed source\n') +
        Buffer.byteLength(HEAD_TEXT) +
        Buffer.byteLength(PLAN_TEXT)
    })
    expect(readFileSync(join(targetRepoPath, 'README.md'), 'utf8')).toBe(README_TEXT)
    expect(readFileSync(join(targetRepoPath, 'CHANGELOG.md'), 'utf8')).toBe('new file\n')
    expect(readFileSync(join(targetRepoPath, 'src', 'app.ts'), 'utf8')).toBe(APP_TEXT)
    expect(readFileSync(join(targetWsPath, 'notes', 'plan.md'), 'utf8')).toBe(PLAN_TEXT)
    expect(fx.targetStore.repoList).toHaveLength(1)
    expect(fx.targetStore.folderWorkspaces.filter((ws) => ws.id === 'ws-src')).toHaveLength(1)
    expect(fx.targetStore.store.getBots()).toHaveLength(1)
  })

  it('keeps existing target bots and pre-existing target project paths intact', async () => {
    const fx = makeProjectFixture()
    const manifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    const projectEntry = manifest.entries.find((entry) => entry.kind === 'project')!
    const workspaceEntry = manifest.entries.find((entry) => entry.kind === 'workspace')!
    fx.targetStore.store.saveBot(
      makeTestBot({
        id: 'existing-bot',
        name: 'Existing',
        folder: 'existing',
        folderWorkspaceId: 'fw-existing'
      })
    )
    mkdirSync(join(fx.targetDir, 'bots', 'existing'), { recursive: true })
    fx.targetStore.folderWorkspaces.push({
      id: 'fw-existing',
      projectGroupId: 'grp-existing',
      name: 'Existing',
      folderPath: join(fx.targetDir, 'bots', 'existing'),
      connectionId: null,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    } as unknown as FolderWorkspace)
    const existingRepoPath = join(fx.targetRoot, projectEntry.relativeDir)
    writeFileAt(join(existingRepoPath, 'README.md'), 'target readme\n')
    fx.targetStore.store.addRepo!({
      id: 'preexisting-repo',
      path: existingRepoPath,
      displayName: 'Target Repo',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'folder',
      connectionId: null,
      executionHostId: 'local'
    } as Repo)
    const existingWsPath = join(fx.targetRoot, workspaceEntry.relativeDir)
    fx.targetStore.folderWorkspaces.push({
      id: 'preexisting-ws',
      projectGroupId: 'grp-existing',
      name: 'Target Workspace',
      folderPath: existingWsPath,
      connectionId: null,
      linkedTask: null,
      comment: '',
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 1,
      lastActivityAt: 1,
      createdAt: 1,
      updatedAt: 1
    } as unknown as FolderWorkspace)

    const { env } = wireProjectSync(fx)
    const request = projectRequest({
      targetBotId: 'existing-bot',
      createIfMissing: false,
      targetDir: fx.targetRoot
    })
    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.target).toEqual({ botId: 'existing-bot', botName: 'Existing', created: false })
    expect(pushed.stats.projects).toEqual({ added: 0, skipped: 1 })
    expect(pushed.stats.workspaces).toEqual({ added: 0, skipped: 1 })
    expect(pushed.stats.projectFiles).toEqual({ added: 3, skipped: 1 })
    expect(pushed.stats.projectBytes).toEqual({
      added: BOT_FILES_BYTES - Buffer.byteLength(README_TEXT),
      skipped: Buffer.byteLength(README_TEXT)
    })
    expect(pushed.conflicts).toEqual(
      expect.arrayContaining([
        'project:Repo Src (kept existing)',
        'workspace:Research (kept existing)'
      ])
    )
    expect(pushed.conflicts.some((entry) => entry.includes('README.md (kept existing)'))).toBe(true)
    expect(fx.targetStore.repoList.map((repo) => repo.id)).toEqual(['preexisting-repo'])
    expect(fx.targetStore.repoList[0]).toMatchObject({
      displayName: 'Target Repo',
      path: existingRepoPath,
      kind: 'folder'
    })
    expect(fx.targetStore.folderWorkspaces.find((ws) => ws.id === 'preexisting-ws')).toMatchObject({
      name: 'Target Workspace',
      folderPath: existingWsPath
    })
    expect(fx.targetStore.folderWorkspaces.some((ws) => ws.id === 'ws-src')).toBe(false)
    expect(readFileSync(join(existingRepoPath, 'README.md'), 'utf8')).toBe('target readme\n')
    expect(readFileSync(join(existingRepoPath, 'src', 'app.ts'), 'utf8')).toBe(APP_TEXT)
    expect(readFileSync(join(existingWsPath, 'notes', 'plan.md'), 'utf8')).toBe(PLAN_TEXT)
    const existingBot = fx.targetStore.store.getBots().find((bot) => bot.id === 'existing-bot')
    expect(existingBot).toMatchObject({ name: 'Existing', folder: 'existing' })
    const preexistingProject = fx.targetStore.projectList.find((project) =>
      project.sourceRepoIds.includes('preexisting-repo')
    )!
    expect(existingBot?.projectId).toBe(preexistingProject.id)

    await expect(
      pushBotSyncFromEnv(
        env,
        projectRequest({ targetBotId: 'ghost-bot', createIfMissing: false }),
        true
      )
    ).rejects.toMatchObject({ code: 'target_bot_missing' })
  })

  it('uses the remembered target directory, defaults to the workspace root, and rejects relative paths', async () => {
    const fx = makeProjectFixture()
    fx.targetStore.setSettings({ workspaceDir: fx.defaultRoot })
    const { env } = wireProjectSync(fx)

    await expect(getBotSyncTargetInfoFromEnv(env, 'env-target')).resolves.toEqual({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      defaultDir: fx.defaultRoot,
      rememberedDir: null
    })

    const base = projectRequest({ targetDir: undefined })
    const invalid = await pushBotSyncFromEnv(
      env,
      { ...base, targetDir: 'relative/path' },
      true
    ).catch((error: unknown) => error)
    expect(invalid).toMatchObject({ code: 'bot_sync_target_dir_invalid' })

    const chosenRoot = join(fx.root, 'chosen-root')
    const firstPush = await pushBotSyncFromEnv(env, { ...base, targetDir: chosenRoot }, false)
    expect(firstPush.projectRoot).toBe(chosenRoot)
    expect(fx.targetStore.repoList[0]?.path.startsWith(chosenRoot)).toBe(true)
    await expect(getBotSyncTargetInfoFromEnv(env, 'env-target')).resolves.toEqual({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      defaultDir: fx.defaultRoot,
      rememberedDir: chosenRoot
    })

    const rememberedPreview = await pushBotSyncFromEnv(env, { ...base, targetDir: undefined }, true)
    expect(rememberedPreview.projectRoot).toBe(chosenRoot)
    expect(rememberedPreview.stats.projects).toEqual({ added: 0, skipped: 1 })

    const defaulted = await pushBotSyncFromEnv(
      env,
      projectRequest({ targetBotId: 'second-bot', targetDir: undefined }),
      false
    )
    expect(defaulted.projectRoot).toBe(chosenRoot)
  })

  it('falls back to the default workspace directory when no directory was chosen or remembered', async () => {
    const fx = makeProjectFixture()
    fx.targetStore.setSettings({ workspaceDir: fx.defaultRoot })
    const { env } = wireProjectSync(fx)
    const pushed = await pushBotSyncFromEnv(
      env,
      projectRequest({ targetBotId: 'bot-default', targetDir: undefined }),
      false
    )
    expect(pushed.projectRoot).toBe(fx.defaultRoot)
    expect(fx.targetStore.repoList[0]?.path.startsWith(fx.defaultRoot)).toBe(true)
  })

  it('reads target info directly when the remembered entry is malformed', async () => {
    const fx = makeProjectFixture()
    fx.targetStore.setSettings({ workspaceDir: fx.defaultRoot })
    writeFileAt(
      join(fx.targetDir, 'bot-sync-target-state.json'),
      '{"rememberedDirs":{"default":3}}'
    )
    const info = await readBotSyncTargetInfo(
      { store: fx.targetStore.store, profileDirectory: () => fx.targetDir },
      { protocolVersion: BOT_SYNC_PROTOCOL_VERSION, sourceKey: 'default' }
    )
    expect(info).toEqual({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      defaultDir: fx.defaultRoot,
      rememberedDir: null
    })
  })

  it('streams large project files in chunked frames, retries transient chunk failures, and resumes an interrupted push', async () => {
    const fx = makeProjectFixture({ bigFileBytes: BIG_FILE_BYTES })
    let transientFailures = 0
    const transient = wireProjectSync(fx, {
      beforeCall: (call) => {
        if (
          call.method === BOT_SYNC_PROJECT_CHUNK_METHOD &&
          (call.params as { chunkIndex?: number }).chunkIndex === 1 &&
          transientFailures === 0
        ) {
          transientFailures += 1
          throw Object.assign(new Error('connect ECONNRESET'), { code: 'offline' })
        }
      }
    })
    const request = projectRequest({ targetDir: fx.targetRoot })
    const pushed = await pushBotSyncFromEnv(transient.env, request, false)
    const chunkCalls = transient.calls.filter(
      (call) => call.method === BOT_SYNC_PROJECT_CHUNK_METHOD
    )
    const chunksPerFile = Math.ceil(BIG_FILE_BYTES / BOT_SYNC_PROJECT_CHUNK_BYTES)
    expect(chunksPerFile).toBe(4)
    expect(chunkCalls).toHaveLength(4 + chunksPerFile + 1)
    for (const call of chunkCalls) {
      const params = call.params as { data: string; totalBytes: number }
      expect(params.data.length).toBeLessThanOrEqual(BOT_SYNC_PROJECT_CHUNK_BASE64_MAX)
    }
    const blobChunks = chunkCalls.filter(
      (call) => (call.params as { totalBytes: number }).totalBytes === BIG_FILE_BYTES
    )
    expect(
      blobChunks.map((call) => {
        const params = call.params as { chunkIndex: number; offset: number; final: boolean }
        return { chunkIndex: params.chunkIndex, offset: params.offset, final: params.final }
      })
    ).toEqual([
      { chunkIndex: 0, offset: 0, final: false },
      { chunkIndex: 1, offset: BOT_SYNC_PROJECT_CHUNK_BYTES, final: false },
      { chunkIndex: 1, offset: BOT_SYNC_PROJECT_CHUNK_BYTES, final: false },
      { chunkIndex: 2, offset: BOT_SYNC_PROJECT_CHUNK_BYTES * 2, final: false },
      { chunkIndex: 3, offset: BOT_SYNC_PROJECT_CHUNK_BYTES * 3, final: true }
    ])
    expect(pushed.stats.projectFiles).toEqual({ added: 5, skipped: 0 })
    const targetWs = fx.targetStore.folderWorkspaces.find((ws) => ws.id === 'ws-src')!
    expect(Buffer.compare(readFileSync(join(targetWs.folderPath, 'blob.bin')), fx.bigBlob)).toBe(0)

    const interruptedFx = makeProjectFixture({ bigFileBytes: BIG_FILE_BYTES })
    let interruptedOnce = false
    const interrupted = wireProjectSync(interruptedFx, {
      beforeCall: (call) => {
        if (
          call.method === BOT_SYNC_PROJECT_CHUNK_METHOD &&
          (call.params as { chunkIndex?: number }).chunkIndex === 1 &&
          !interruptedOnce
        ) {
          interruptedOnce = true
          throw new Error('target crashed mid-transfer')
        }
      }
    })
    const interruptedRequest = projectRequest({ targetDir: interruptedFx.targetRoot })
    const failed = await pushBotSyncFromEnv(interrupted.env, interruptedRequest, false).catch(
      (error: unknown) => error
    )
    expect(failed).toMatchObject({ code: 'bot_sync_failed' })
    const interruptedWs = interruptedFx.targetStore.folderWorkspaces.find(
      (ws) => ws.id === 'ws-src'
    )!
    expect(existsSync(join(interruptedWs.folderPath, 'blob.bin'))).toBe(false)

    const retried = await pushBotSyncFromEnv(interrupted.env, interruptedRequest, false)
    expect(retried.stats.projectFiles).toEqual({ added: 2, skipped: 3 })
    expect(
      Buffer.compare(
        readFileSync(join(interruptedWs.folderPath, 'blob.bin')),
        interruptedFx.bigBlob
      )
    ).toBe(0)
  })

  it('rejects unsafe relative paths in target project entries, file checks and chunks', async () => {
    const fx = makeProjectFixture()
    const { env } = wireProjectSync(fx)
    const begin = await applyRuntimeBotSyncProjectBegin(
      {
        parts: {
          host: { store: fx.targetStore.store }
        }
      },
      BotSyncProjectBeginParams.parse({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        targetRoot: fx.targetRoot,
        dryRun: false,
        sourceKey: 'default',
        source: { botId: 'source-bot', botName: 'Strategy' },
        target: { botId: 'new-bot-1', createIfMissing: true },
        entries: [
          {
            key: 'project:proj-src:repo-src',
            kind: 'project',
            sourceId: 'repo-src',
            name: 'Escape',
            relativeDir: '../escape'
          }
        ]
      })
    )
    expect(begin.stats.projects).toEqual({ added: 0, skipped: 1 })
    expect(begin.conflicts[0]).toContain('invalid folder path')
    expect(begin.entries).toEqual([])
    expect(existsSync(join(fx.root, 'escape'))).toBe(false)

    const check = await applyRuntimeBotSyncProjectFiles(
      {
        parts: {
          host: { store: fx.targetStore.store }
        }
      },
      BotSyncProjectFilesParams.parse({
        protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
        targetRoot: fx.targetRoot,
        dryRun: false,
        files: [{ relativePath: '../outside.txt', size: 3 }]
      })
    )
    expect(check).toMatchObject({
      missing: [],
      added: 0,
      skipped: 1,
      bytesAdded: 0,
      bytesSkipped: 0
    })

    await expect(
      pushBotSyncFromEnv(
        env,
        projectRequest({ targetDir: fx.targetRoot, sourceBotId: 'ghost' }),
        true
      )
    ).rejects.toMatchObject({ code: 'source_bot_missing' })

    await expect(
      applyRuntimeBotSyncProjectChunk(
        {
          parts: {
            host: { store: fx.targetStore.store }
          }
        },
        BotSyncProjectChunkParams.parse({
          protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
          requestId: 'req-unsafe',
          targetRoot: fx.targetRoot,
          relativePath: 'projects/safe/../../escape.txt',
          chunkIndex: 0,
          offset: 0,
          totalBytes: 3,
          data: Buffer.from('bad').toString('base64'),
          final: true
        })
      )
    ).rejects.toMatchObject({ code: 'bot_sync_target_dir_invalid' })
  })

  it('chunks oversized project manifests and reassembles them on the target', async () => {
    const fx = makeProjectFixture()
    const { env, calls } = wireProjectSync(fx)
    const directories = Array.from(
      { length: 9_000 },
      (_, index) => `../${'a'.repeat(90)}-${String(index).padStart(4, '0')}`
    )
    const params = BotSyncProjectBeginParams.parse({
      protocolVersion: BOT_SYNC_PROTOCOL_VERSION,
      targetRoot: fx.targetRoot,
      dryRun: true,
      sourceKey: 'default',
      source: { botId: 'source-bot', botName: 'Strategy' },
      target: { botId: 'new-bot-1', createIfMissing: true },
      entries: [
        {
          key: 'project:proj-src:repo-src',
          kind: 'project',
          sourceId: 'repo-src',
          name: 'Big Manifest',
          relativeDir: 'projects/big-manifest',
          directories
        }
      ]
    })

    const result = await sendBotSyncProjectBegin(env, 'env-target', 'req-big-begin', params)
    expect(result).toMatchObject({
      dryRun: true,
      targetRoot: fx.targetRoot,
      stats: {
        projects: { added: 1, skipped: 0 },
        projectDirs: { added: 0, skipped: 9_000 }
      }
    })
    expect(result.conflicts).toHaveLength(100)
    const chunkCalls = calls.filter((call) => call.method === BOT_SYNC_PROJECT_BEGIN_CHUNK_METHOD)
    expect(chunkCalls.length).toBeGreaterThan(1)
    expect(calls.some((call) => call.method === BOT_SYNC_PROJECT_BEGIN_METHOD)).toBe(false)
    chunkCalls.forEach((call, index) => {
      const raw = JSON.stringify(call.params)
      const bytes = Buffer.byteLength(raw, 'utf8')
      expect(bytes).toBeLessThanOrEqual(PAIRED_REQUEST_PARAMS_MAX_BYTES)
      expect(bytes).toBeLessThan(REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES)
      const chunk = BotSyncProjectBeginChunkParams.parse(JSON.parse(raw))
      expect(chunk.chunkIndex).toBe(index)
      expect(chunk.offset).toBe(index * BOT_SYNC_PAYLOAD_CHUNK_BYTES)
      expect(chunk.data.length).toBeLessThanOrEqual(BOT_SYNC_PAYLOAD_CHUNK_BASE64_MAX)
      expect(chunk.final).toBe(index === chunkCalls.length - 1)
    })
  })

  it('splits project file manifest pages so long paths stay under the remote JSON limit', async () => {
    const fx = makeProjectFixture()
    const { env, calls } = wireProjectSync(fx)
    const files: BotSyncSourceProjectFile[] = Array.from({ length: 500 }, (_, index) => ({
      entryKey: 'project:proj-src:repo-src',
      relativePath: `projects/${'中'.repeat(900)}-${String(index).padStart(4, '0')}`,
      sourcePath: join(fx.repoDir, `missing-${index}.txt`),
      size: 1
    }))
    const stats = emptyBotSyncStats()
    const conflicts: string[] = []
    await syncProjectFiles(
      env,
      projectRequest({ targetDir: fx.targetRoot }),
      'req-big-files',
      fx.targetRoot,
      files,
      true,
      stats,
      conflicts
    )
    const fileCalls = calls.filter((call) => call.method === BOT_SYNC_PROJECT_FILES_METHOD)
    expect(fileCalls.length).toBeGreaterThan(1)
    const seen: string[] = []
    for (const call of fileCalls) {
      const raw = JSON.stringify(call.params)
      const bytes = Buffer.byteLength(raw, 'utf8')
      expect(bytes).toBeLessThanOrEqual(PAIRED_REQUEST_PARAMS_MAX_BYTES)
      expect(bytes).toBeLessThan(REMOTE_RUNTIME_MAX_INBOUND_REQUEST_JSON_BYTES)
      const parsed = BotSyncProjectFilesParams.parse(JSON.parse(raw))
      expect(parsed.files.length).toBeLessThanOrEqual(400)
      seen.push(...parsed.files.map((file) => file.relativePath))
    }
    expect(seen).toEqual(files.map((file) => file.relativePath))
  })
})
