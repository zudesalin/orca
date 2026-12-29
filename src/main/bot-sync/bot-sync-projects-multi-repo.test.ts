import { afterEach, describe, expect, it } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  createTestSyncStore,
  makeTestBot,
  type TestSyncStore
} from '../computer-sync/computer-sync-test-fixture'
import { collectBotSyncProjects } from './bot-sync-projects'
import { pushBotSyncFromEnv } from './bot-sync-runtime'
import { projectRequest, wireProjectSync } from './bot-sync-projects-test-harness'
import type { Project } from '../../shared/project/project-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'

const tempDirs: string[] = []

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-sync-multi-repo-'))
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

const HEAD_TEXT = 'ref: refs/heads/main\n'
const API_README = '# api\n'
const WEB_README = '# web\n'
const API_SERVER = 'export const api = 1\n'
const WEB_PAGE = 'export const page = 1\n'

type MultiRepoFixture = {
  root: string
  sourceDir: string
  targetDir: string
  targetRoot: string
  sourceStore: TestSyncStore
  targetStore: TestSyncStore
  projectDir: string
  repoADir: string
  repoBDir: string
}

function makeMultiRepoFixture(): MultiRepoFixture {
  const root = makeRoot()
  const sourceDir = join(root, 'source')
  const targetDir = join(root, 'target')
  const targetRoot = join(root, 'target-root')
  mkdirSync(sourceDir, { recursive: true })
  mkdirSync(targetDir, { recursive: true })
  const sourceStore = createTestSyncStore(sourceDir)
  const targetStore = createTestSyncStore(targetDir)
  const projectDir = join(sourceDir, 'workspace')
  const repoADir = join(projectDir, 'services', 'api')
  const repoBDir = join(projectDir, 'services', 'web')
  writeFileAt(join(repoADir, 'README.md'), API_README)
  writeFileAt(join(repoADir, '.git', 'HEAD'), HEAD_TEXT)
  writeFileAt(join(repoADir, 'src', 'server.ts'), API_SERVER)
  mkdirSync(join(repoADir, 'cache', 'empty'), { recursive: true })
  mkdirSync(join(repoADir, 'empty-dir'), { recursive: true })
  writeFileAt(join(repoBDir, 'README.md'), WEB_README)
  writeFileAt(join(repoBDir, '.git', 'HEAD'), HEAD_TEXT)
  writeFileAt(join(repoBDir, 'src', 'page.tsx'), WEB_PAGE)
  mkdirSync(join(repoBDir, 'docs', 'empty-notes'), { recursive: true })
  const homeDir = join(sourceDir, 'bots', 'strategy')
  writeFileAt(join(homeDir, 'SOUL.md'), 'source soul')

  sourceStore.store.saveBot(
    makeTestBot({
      id: 'source-bot',
      name: 'Strategy',
      folder: 'strategy',
      folderWorkspaceId: 'fw-home',
      projectId: 'proj-multi'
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
    id: 'proj-multi',
    displayName: 'Multi Workspace',
    badgeColor: '#334455',
    sourceRepoIds: ['repo-a', 'repo-b'],
    members: [
      {
        id: 'member_repo-a',
        displayName: 'API',
        kind: 'git',
        repoId: 'repo-a',
        sourcePath: repoADir
      },
      {
        id: 'member_repo-b',
        displayName: 'Web',
        kind: 'git',
        repoId: 'repo-b',
        sourcePath: repoBDir
      }
    ],
    createdAt: 1,
    updatedAt: 1
  } as unknown as Project)
  sourceStore.repoList.push(
    {
      id: 'repo-a',
      path: repoADir,
      displayName: 'API',
      badgeColor: '#334455',
      addedAt: 1,
      kind: 'git',
      connectionId: null,
      executionHostId: 'local'
    } as Repo,
    {
      id: 'repo-b',
      path: repoBDir,
      displayName: 'Web',
      badgeColor: '#556677',
      addedAt: 1,
      kind: 'git',
      connectionId: null,
      executionHostId: 'local'
    } as Repo
  )
  sourceStore.folderWorkspaces.push({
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
  } as unknown as FolderWorkspace)

  return {
    root,
    sourceDir,
    targetDir,
    targetRoot,
    sourceStore,
    targetStore,
    projectDir,
    repoADir,
    repoBDir
  }
}

describe('bot sync multi-repo projects', () => {
  it('maps every repo of a multi-repo project and recreates empty directories', async () => {
    const fx = makeMultiRepoFixture()
    const { env } = wireProjectSync(fx)
    const request = projectRequest({ targetDir: fx.targetRoot })
    const manifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    expect(manifest.entries).toHaveLength(2)
    const apiEntry = manifest.entries.find((entry) => entry.name === 'API')!
    const webEntry = manifest.entries.find((entry) => entry.name === 'Web')!
    expect(apiEntry.kind).toBe('project')
    expect(webEntry.kind).toBe('project')
    expect(apiEntry.sourceProjectId).toBe('proj-multi')
    expect(webEntry.sourceProjectId).toBe('proj-multi')
    expect(apiEntry.sourceProjectMultiRepo).toBe(true)
    expect(webEntry.sourceProjectMultiRepo).toBe(true)
    expect(apiEntry.relativeDir.startsWith('projects/')).toBe(true)
    const apiParent = apiEntry.relativeDir.slice(0, apiEntry.relativeDir.lastIndexOf('/'))
    const webParent = webEntry.relativeDir.slice(0, webEntry.relativeDir.lastIndexOf('/'))
    expect(apiParent).toContain('multi-workspace')
    expect(webParent).toBe(apiParent)
    expect(apiEntry.relativeDir.endsWith('/api')).toBe(true)
    expect(webEntry.relativeDir.endsWith('/web')).toBe(true)
    expect(apiEntry.directories).toEqual(['cache/empty', 'empty-dir'])
    expect(webEntry.directories).toEqual(['docs/empty-notes'])

    const sourceBytes = manifest.files.reduce((total, file) => total + file.size, 0)
    const preview = await pushBotSyncFromEnv(env, request, true)
    expect(preview.stats.projects).toEqual({ added: 2, skipped: 0 })
    expect(preview.stats.projectDirs).toEqual({ added: 3, skipped: 0 })
    expect(preview.stats.projectFiles).toEqual({ added: 6, skipped: 0 })
    expect(preview.stats.projectBytes).toEqual({ added: sourceBytes, skipped: 0 })
    expect(fx.targetStore.repoList).toEqual([])
    expect(fx.targetStore.projectList).toEqual([])
    expect(existsSync(fx.targetRoot)).toBe(false)

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.projects).toEqual({ added: 2, skipped: 0 })
    expect(pushed.stats.projectDirs).toEqual({ added: 3, skipped: 0 })
    expect(pushed.stats.projectFiles).toEqual({ added: 6, skipped: 0 })
    expect(pushed.stats.projectBytes).toEqual({ added: sourceBytes, skipped: 0 })

    expect(fx.targetStore.repoList).toHaveLength(2)
    const targetRepoA = fx.targetStore.repoList.find((repo) => repo.id === 'repo-a')!
    const targetRepoB = fx.targetStore.repoList.find((repo) => repo.id === 'repo-b')!
    expect(targetRepoA.path).toBe(join(fx.targetRoot, apiEntry.relativeDir))
    expect(targetRepoB.path).toBe(join(fx.targetRoot, webEntry.relativeDir))
    expect(readFileSync(join(targetRepoA.path, 'src', 'server.ts'), 'utf8')).toBe(API_SERVER)
    expect(readFileSync(join(targetRepoB.path, 'src', 'page.tsx'), 'utf8')).toBe(WEB_PAGE)
    expect(statSync(join(targetRepoA.path, 'cache', 'empty')).isDirectory()).toBe(true)
    expect(statSync(join(targetRepoA.path, 'empty-dir')).isDirectory()).toBe(true)
    expect(statSync(join(targetRepoB.path, 'docs', 'empty-notes')).isDirectory()).toBe(true)

    const createdBot = fx.targetStore.botList.find((bot) => bot.id === 'new-bot-1')!
    const targetProject = fx.targetStore.projectList.find(
      (project) => project.id === createdBot.projectId
    )!
    expect(targetProject.isStandalone).toBe(true)
    expect(targetProject.displayName).toBe('Multi Workspace')
    expect(targetProject.badgeColor).toBe('#334455')
    expect([...targetProject.sourceRepoIds].sort()).toEqual(['repo-a', 'repo-b'])
    expect((targetProject.members ?? []).map((member) => member.repoId).sort()).toEqual([
      'repo-a',
      'repo-b'
    ])
    expect(targetProject.members?.find((member) => member.repoId === 'repo-a')).toMatchObject({
      displayName: 'API',
      kind: 'git',
      sourcePath: targetRepoA.path
    })
    expect(targetProject.members?.find((member) => member.repoId === 'repo-b')).toMatchObject({
      displayName: 'Web',
      kind: 'git',
      sourcePath: targetRepoB.path
    })
    for (const repo of [targetRepoA, targetRepoB]) {
      expect(
        fx.targetStore.projectHostSetups.some(
          (setup) => setup.repoId === repo.id && setup.path === repo.path
        )
      ).toBe(true)
    }
  })

  it('skips existing target files and folders on repeated multi-repo syncs without overwriting them', async () => {
    const fx = makeMultiRepoFixture()
    const { env } = wireProjectSync(fx)
    const request = projectRequest({ targetDir: fx.targetRoot })
    const manifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    const apiEntry = manifest.entries.find((entry) => entry.name === 'API')!
    const webEntry = manifest.entries.find((entry) => entry.name === 'Web')!
    await pushBotSyncFromEnv(env, request, false)
    const targetRepoAPath = join(fx.targetRoot, apiEntry.relativeDir)
    const targetRepoBPath = join(fx.targetRoot, webEntry.relativeDir)
    const targetProjectId = fx.targetStore.botList.find((bot) => bot.id === 'new-bot-1')!.projectId

    writeFileAt(join(targetRepoAPath, 'target-only.md'), 'keep target\n')
    mkdirSync(join(targetRepoAPath, 'target-only-dir'))
    writeFileAt(join(fx.repoADir, 'README.md'), '# api changed\n')
    writeFileAt(join(fx.repoBDir, 'README.md'), '# web changed\n')
    writeFileAt(join(fx.repoBDir, 'src', 'extra.ts'), 'export const extra = 1\n')
    rmSync(join(targetRepoBPath, 'docs', 'empty-notes'), { recursive: true, force: true })

    const updatedManifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    const extraFile = updatedManifest.files.find((file) =>
      file.relativePath.endsWith('/src/extra.ts')
    )!
    const updatedSourceBytes = updatedManifest.files.reduce((total, file) => total + file.size, 0)
    expect(updatedManifest.files).toHaveLength(7)

    const replayPreview = await pushBotSyncFromEnv(env, request, true)
    expect(replayPreview.target.created).toBe(false)
    expect(replayPreview.stats.projects).toEqual({ added: 0, skipped: 2 })
    expect(replayPreview.stats.projectDirs).toEqual({ added: 1, skipped: 2 })
    expect(replayPreview.stats.projectFiles).toEqual({ added: 1, skipped: 6 })
    expect(replayPreview.stats.projectBytes).toEqual({
      added: extraFile.size,
      skipped: updatedSourceBytes - extraFile.size
    })
    expect(replayPreview.conflicts).toEqual(
      expect.arrayContaining(['project:API (kept existing)', 'project:Web (kept existing)'])
    )
    expect(
      replayPreview.conflicts.some(
        (entry) => entry.startsWith('dir:') && entry.includes('(kept existing)')
      )
    ).toBe(true)
    expect(
      replayPreview.conflicts.some((entry) => entry.includes('README.md (kept existing)'))
    ).toBe(true)

    const replay = await pushBotSyncFromEnv(env, request, false)
    expect(replay.stats.projects).toEqual({ added: 0, skipped: 2 })
    expect(replay.stats.projectDirs).toEqual({ added: 1, skipped: 2 })
    expect(replay.stats.projectFiles).toEqual({ added: 1, skipped: 6 })
    expect(readFileSync(join(targetRepoAPath, 'README.md'), 'utf8')).toBe(API_README)
    expect(readFileSync(join(targetRepoBPath, 'README.md'), 'utf8')).toBe(WEB_README)
    expect(readFileSync(join(targetRepoAPath, 'target-only.md'), 'utf8')).toBe('keep target\n')
    expect(statSync(join(targetRepoAPath, 'target-only-dir')).isDirectory()).toBe(true)
    expect(statSync(join(targetRepoBPath, 'docs', 'empty-notes')).isDirectory()).toBe(true)
    expect(readFileSync(join(targetRepoBPath, 'src', 'extra.ts'), 'utf8')).toBe(
      'export const extra = 1\n'
    )
    expect(fx.targetStore.repoList).toHaveLength(2)
    expect(fx.targetStore.botList).toHaveLength(1)
    expect(fx.targetStore.botList[0]!.projectId).toBe(targetProjectId)
    const coveringProjects = fx.targetStore.projectList.filter(
      (project) =>
        project.isStandalone &&
        ['repo-a', 'repo-b'].every((repoId) => project.sourceRepoIds.includes(repoId))
    )
    expect(coveringProjects).toHaveLength(1)
    expect(coveringProjects[0]!.id).toBe(targetProjectId)

    const finalPreview = await pushBotSyncFromEnv(env, request, true)
    expect(finalPreview.stats.projects).toEqual({ added: 0, skipped: 2 })
    expect(finalPreview.stats.projectDirs).toEqual({ added: 0, skipped: 3 })
    expect(finalPreview.stats.projectFiles).toEqual({ added: 0, skipped: 7 })
  })

  it('keeps a pre-existing target repo and still registers every repo on the synced target project', async () => {
    const fx = makeMultiRepoFixture()
    const { env } = wireProjectSync(fx)
    const request = projectRequest({ targetDir: fx.targetRoot })
    const manifest = await collectBotSyncProjects(
      { store: fx.sourceStore.store },
      fx.sourceStore.store.getBots()[0]!
    )
    const apiEntry = manifest.entries.find((entry) => entry.name === 'API')!
    const webEntry = manifest.entries.find((entry) => entry.name === 'Web')!
    const existingRepoPath = join(fx.targetRoot, apiEntry.relativeDir)
    writeFileAt(join(existingRepoPath, 'README.md'), 'target api readme\n')
    fx.targetStore.store.addRepo!({
      id: 'preexisting-api',
      path: existingRepoPath,
      displayName: 'Target API',
      badgeColor: '#000000',
      addedAt: 1,
      kind: 'folder',
      connectionId: null,
      executionHostId: 'local'
    } as Repo)
    const existingEmptyDir = join(fx.targetRoot, webEntry.relativeDir, 'docs', 'empty-notes')
    mkdirSync(existingEmptyDir, { recursive: true })
    writeFileAt(join(existingEmptyDir, 'keep.txt'), 'keep\n')

    const pushed = await pushBotSyncFromEnv(env, request, false)
    expect(pushed.stats.projects).toEqual({ added: 1, skipped: 1 })
    expect(pushed.stats.projectDirs).toEqual({ added: 2, skipped: 1 })
    expect(pushed.stats.projectFiles).toEqual({ added: 5, skipped: 1 })
    expect(pushed.conflicts).toEqual(expect.arrayContaining(['project:API (kept existing)']))
    expect(
      pushed.conflicts.some(
        (entry) => entry.startsWith('dir:') && entry.includes('(kept existing)')
      )
    ).toBe(true)
    expect(pushed.conflicts.some((entry) => entry.includes('README.md (kept existing)'))).toBe(true)
    expect(fx.targetStore.repoList).toHaveLength(2)
    const preexisting = fx.targetStore.repoList.find((repo) => repo.id === 'preexisting-api')!
    expect(preexisting).toMatchObject({
      displayName: 'Target API',
      path: existingRepoPath,
      kind: 'folder'
    })
    expect(fx.targetStore.repoList.some((repo) => repo.id === 'repo-b')).toBe(true)
    expect(readFileSync(join(existingRepoPath, 'README.md'), 'utf8')).toBe('target api readme\n')
    expect(readFileSync(join(existingRepoPath, 'src', 'server.ts'), 'utf8')).toBe(API_SERVER)
    expect(statSync(join(existingRepoPath, 'cache', 'empty')).isDirectory()).toBe(true)
    expect(statSync(join(existingRepoPath, 'empty-dir')).isDirectory()).toBe(true)
    expect(readFileSync(join(existingEmptyDir, 'keep.txt'), 'utf8')).toBe('keep\n')
    const createdBot = fx.targetStore.botList.find((bot) => bot.id === 'new-bot-1')!
    const targetProject = fx.targetStore.projectList.find(
      (project) => project.id === createdBot.projectId
    )!
    expect(targetProject.isStandalone).toBe(true)
    expect([...targetProject.sourceRepoIds].sort()).toEqual(['preexisting-api', 'repo-b'])
    expect((targetProject.members ?? []).map((member) => member.repoId).sort()).toEqual([
      'preexisting-api',
      'repo-b'
    ])
  })
})
