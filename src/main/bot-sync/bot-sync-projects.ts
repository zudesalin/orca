import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { BotSyncProjectEntry } from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOT_SYNC_MAX_PROJECT_FILES,
  BOT_SYNC_MAX_PROJECTS
} from '../../shared/computer-sync/bot-sync-protocol'
import { stripCredentialsDeep } from '../../shared/computer-sync/computer-sync-credentials'
import { getFolderWorkspaceHostId } from '../../shared/folder-workspaces/folder-workspace-host-id'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { Project } from '../../shared/project/project-types'
import type { Repo, RepoKind } from '../../shared/repository/repo-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { BotSyncError } from './bot-sync-error'

export type BotSyncSourceProjectFile = {
  entryKey: string
  /** Full path relative to the chosen target root: `<entry.relativeDir>/<file path>`. */
  relativePath: string
  sourcePath: string
  size: number
}

export type BotSyncProjectManifest = {
  entries: BotSyncProjectEntry[]
  files: BotSyncSourceProjectFile[]
}

export type BotSyncProjectSourceDeps = {
  store: RuntimeStore | null
}

const MAX_PROJECT_DEPTH = 32
const SKIPPED_NAMES = new Set(['.DS_Store'])

function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
  return slug.length > 0 ? slug : 'item'
}

function shortId(id: string): string {
  const clean = id.toLowerCase().replace(/[^a-z0-9]/gu, '')
  if (clean.length > 0) {
    return clean.slice(0, 8)
  }
  return createHash('sha256').update(id).digest('hex').slice(0, 8)
}

function normalizePath(path: string): string {
  return resolve(path)
}

function comparePath(path: string): string {
  return normalizePath(path).replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

function allocateRelativeDir(prefix: string, name: string, id: string, used: Set<string>): string {
  const base = `${prefix}/${slugify(name)}-${shortId(id)}`
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

async function isDirectory(path: string): Promise<boolean> {
  const stats = await lstat(path).catch(() => null)
  return stats !== null && stats.isDirectory() && !stats.isSymbolicLink()
}

function projectGroupNameOf(
  groups: readonly { id: string; name: string }[],
  groupId: string | null | undefined
): string | undefined {
  if (!groupId) {
    return undefined
  }
  return groups.find((group) => group.id === groupId)?.name
}

function detectRepoKind(repo: Repo | undefined, path: string): RepoKind {
  if (repo?.kind === 'git' || repo?.kind === 'folder') {
    return repo.kind
  }
  return existsSync(join(path, '.git')) ? 'git' : 'folder'
}

function isBotOwnedLocalWorkspace(
  workspace: FolderWorkspace,
  botId: string,
  sourceFolderWorkspaceId: string,
  groups: readonly ProjectGroup[]
): boolean {
  if (workspace.id === sourceFolderWorkspaceId) {
    return false
  }
  if (!workspace.botOwner || workspace.botOwner.released || workspace.botOwner.botId !== botId) {
    return false
  }
  return getFolderWorkspaceHostId(workspace, groups) === LOCAL_EXECUTION_HOST_ID
}

function repoEntrySourceId(project: Project, path: string, repo: Repo | undefined): string {
  if (repo?.id) {
    return repo.id
  }
  const digest = createHash('sha256')
    .update(`${project.id}\u0000${comparePath(path)}`)
    .digest('hex')
  return `botrepo-${digest.slice(0, 24)}`
}

export async function collectBotSyncProjects(
  deps: BotSyncProjectSourceDeps,
  sourceBot: Bot
): Promise<BotSyncProjectManifest> {
  const store = deps.store
  const projects = store?.getProjects?.() ?? []
  const repos = store?.getRepos?.() ?? []
  const setups = store?.getProjectHostSetups?.() ?? []
  const groups = store?.getProjectGroups?.() ?? []
  const folderWorkspaces = store?.getFolderWorkspaces?.() ?? []

  const botWorkspaces = folderWorkspaces.filter((workspace) =>
    isBotOwnedLocalWorkspace(workspace, sourceBot.id, sourceBot.folderWorkspaceId, groups)
  )

  const projectIds = new Set<string>()
  if (sourceBot.projectId) {
    projectIds.add(sourceBot.projectId)
  }
  for (const workspace of botWorkspaces) {
    if (workspace.projectId) {
      projectIds.add(workspace.projectId)
    }
  }

  const entries: BotSyncProjectEntry[] = []
  const entryPaths = new Map<string, string>()
  const usedDirs = new Set<string>()
  const usedPaths = new Set<string>()

  for (const projectId of projectIds) {
    if (entries.length >= BOT_SYNC_MAX_PROJECTS) {
      throw new BotSyncError(
        'bot_sync_too_large',
        'This bot has too many projects to sync in one pass.'
      )
    }
    const project = projects.find((entry) => entry.id === projectId)
    if (!project) {
      continue
    }
    const memberRepoIds = new Set<string>(project.sourceRepoIds ?? [])
    const memberPaths: { path: string; repoId?: string; displayName?: string }[] = []
    for (const member of project.members ?? []) {
      if (member.repoId) {
        memberRepoIds.add(member.repoId)
      }
      if (member.sourcePath) {
        memberPaths.push({ path: member.sourcePath, repoId: member.repoId })
      }
    }
    for (const setup of setups) {
      if (setup.projectId !== project.id || setup.hostId !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      if (setup.repoId) {
        memberRepoIds.add(setup.repoId)
      }
      if (setup.path) {
        memberPaths.push({ path: setup.path, repoId: setup.repoId || undefined })
      }
    }
    for (const repo of repos) {
      if (!memberRepoIds.has(repo.id)) {
        continue
      }
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      memberPaths.push({ path: repo.path, repoId: repo.id })
    }

    for (const candidate of memberPaths) {
      if (!candidate.path) {
        continue
      }
      const path = normalizePath(candidate.path)
      const pathKey = comparePath(path)
      if (usedPaths.has(pathKey)) {
        continue
      }
      if (!(await isDirectory(path))) {
        continue
      }
      if (entries.length >= BOT_SYNC_MAX_PROJECTS) {
        throw new BotSyncError(
          'bot_sync_too_large',
          'This bot has too many projects to sync in one pass.'
        )
      }
      const repo =
        (candidate.repoId ? repos.find((entry) => entry.id === candidate.repoId) : undefined) ??
        repos.find((entry) => comparePath(entry.path) === pathKey)
      const sourceId = repoEntrySourceId(project, path, repo)
      const name = (repo?.displayName || candidate.displayName || project.displayName || sourceId)
        .trim()
        .slice(0, 200)
      const safeName = name.length > 0 ? name : sourceId
      usedPaths.add(pathKey)
      const relativeDir = allocateRelativeDir('projects', safeName, sourceId, usedDirs)
      const key = `project:${project.id}:${sourceId}`
      entryPaths.set(key, path)
      entries.push({
        key,
        kind: 'project',
        sourceId,
        name: safeName,
        relativeDir,
        sourceProjectId: project.id,
        repoKind: detectRepoKind(repo, path),
        badgeColor: repo?.badgeColor || project.badgeColor || '#64748b',
        ...(repo?.repoIcon
          ? { repoIcon: stripCredentialsDeep(repo.repoIcon) }
          : project.repoIcon
            ? { repoIcon: stripCredentialsDeep(project.repoIcon) }
            : {}),
        ...(projectGroupNameOf(groups, repo?.projectGroupId)
          ? { projectGroupName: projectGroupNameOf(groups, repo?.projectGroupId) }
          : {})
      })
    }
  }

  for (const workspace of botWorkspaces) {
    if (!workspace.folderPath) {
      continue
    }
    const path = normalizePath(workspace.folderPath)
    const pathKey = comparePath(path)
    if (usedPaths.has(pathKey) || !(await isDirectory(path))) {
      continue
    }
    if (entries.length >= BOT_SYNC_MAX_PROJECTS) {
      throw new BotSyncError(
        'bot_sync_too_large',
        'This bot has too many projects to sync in one pass.'
      )
    }
    usedPaths.add(pathKey)
    const name = (workspace.name || 'Workspace').trim().slice(0, 200)
    const sourceId = workspace.id
    const relativeDir = allocateRelativeDir('workspaces', name, sourceId, usedDirs)
    const key = `workspace:${sourceId}`
    entryPaths.set(key, path)
    entries.push({
      key,
      kind: 'workspace',
      sourceId,
      name,
      relativeDir,
      ...(workspace.projectId ? { sourceProjectId: workspace.projectId } : {}),
      projectGroupName: projectGroupNameOf(groups, workspace.projectGroupId) ?? 'Bot workspaces',
      botOwnerHow: workspace.botOwner?.how === 'handed-over' ? 'handed-over' : 'created',
      ...(workspace.createdWithAgent ? { createdWithAgent: workspace.createdWithAgent } : {})
    })
  }

  const files: BotSyncSourceProjectFile[] = []
  for (const entry of entries) {
    const projectPath = entryPaths.get(entry.key)
    if (!projectPath) {
      continue
    }
    await walkProjectFiles(projectPath, entry.relativeDir, entry.key, files)
  }
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  return { entries, files }
}

async function walkProjectFiles(
  rootDir: string,
  relativeDir: string,
  entryKey: string,
  out: BotSyncSourceProjectFile[]
): Promise<void> {
  const stack: { abs: string; rel: string; depth: number }[] = [
    { abs: rootDir, rel: relativeDir, depth: 0 }
  ]
  while (stack.length > 0) {
    const current = stack.pop()!
    if (current.depth > MAX_PROJECT_DEPTH) {
      continue
    }
    const children = await readdir(current.abs, { withFileTypes: true }).catch(() => null)
    if (!children) {
      continue
    }
    children.sort((left, right) => left.name.localeCompare(right.name))
    for (const child of children) {
      if (child.isSymbolicLink() || SKIPPED_NAMES.has(child.name)) {
        continue
      }
      const abs = join(current.abs, child.name)
      const rel = `${current.rel}/${child.name}`
      if (child.isDirectory()) {
        stack.push({ abs, rel, depth: current.depth + 1 })
        continue
      }
      if (!child.isFile()) {
        continue
      }
      const stats = await lstat(abs).catch(() => null)
      if (!stats || !stats.isFile() || stats.isSymbolicLink()) {
        continue
      }
      if (out.length >= BOT_SYNC_MAX_PROJECT_FILES) {
        throw new BotSyncError(
          'bot_sync_too_large',
          'This bot’s projects have too many files to sync in one pass.'
        )
      }
      out.push({ entryKey, relativePath: rel, sourcePath: abs, size: stats.size })
    }
  }
}
