import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { BotSyncProjectEntry } from '../../shared/computer-sync/bot-sync-protocol'
import {
  BOT_SYNC_MAX_PROJECT_DIRS,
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
import {
  allocateRelativeDir,
  comparePath,
  normalizePath,
  planMemberRelativePaths,
  type PlannedProjectMember,
  type ProjectMemberCandidate
} from './bot-sync-projects-layout'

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
  const entrySkipRoots = new Map<string, Set<string>>()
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
    const rawCandidates: {
      path: string
      repoId?: string
      displayName?: string
      relativePath?: string
    }[] = []
    for (const member of project.members ?? []) {
      if (member.repoId) {
        memberRepoIds.add(member.repoId)
      }
      if (member.sourcePath) {
        rawCandidates.push({
          path: member.sourcePath,
          repoId: member.repoId,
          displayName: member.displayName,
          relativePath: member.relativePath
        })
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
        rawCandidates.push({ path: setup.path, repoId: setup.repoId || undefined })
      }
    }
    for (const repo of repos) {
      if (!memberRepoIds.has(repo.id)) {
        continue
      }
      if (getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      rawCandidates.push({ path: repo.path, repoId: repo.id })
    }

    const seenCandidatePaths = new Set<string>()
    const candidates: ProjectMemberCandidate[] = []
    for (const candidate of rawCandidates) {
      if (!candidate.path) {
        continue
      }
      const path = normalizePath(candidate.path)
      const pathKey = comparePath(path)
      if (seenCandidatePaths.has(pathKey) || usedPaths.has(pathKey)) {
        continue
      }
      if (!(await isDirectory(path))) {
        continue
      }
      const repo =
        (candidate.repoId ? repos.find((entry) => entry.id === candidate.repoId) : undefined) ??
        repos.find((entry) => comparePath(entry.path) === pathKey)
      seenCandidatePaths.add(pathKey)
      candidates.push({ ...candidate, path, repo })
    }
    if (candidates.length === 0) {
      continue
    }
    if (entries.length + candidates.length > BOT_SYNC_MAX_PROJECTS) {
      throw new BotSyncError(
        'bot_sync_too_large',
        'This bot has too many projects to sync in one pass.'
      )
    }

    const projectName = (project.displayName || candidates[0]!.displayName || 'Project')
      .trim()
      .slice(0, 200)
    const projectIcon =
      project.repoIcon ?? candidates.find((candidate) => candidate.repo?.repoIcon)?.repo?.repoIcon
    const multiRepo = candidates.length > 1
    const relativePaths = multiRepo ? planMemberRelativePaths(candidates) : ['']
    const projectPrefix = multiRepo
      ? allocateRelativeDir(
          'projects',
          projectName.length > 0 ? projectName : 'project',
          project.id,
          usedDirs
        )
      : ''
    const planned: PlannedProjectMember[] = candidates.map((candidate, index) => {
      const repo = candidate.repo
      const sourceId = repoEntrySourceId(project, candidate.path, repo)
      const name = (repo?.displayName || candidate.displayName || project.displayName || sourceId)
        .trim()
        .slice(0, 200)
      const safeName = name.length > 0 ? name : sourceId
      const relativePath = relativePaths[index] ?? ''
      const relativeDir = multiRepo
        ? relativePath.length > 0
          ? `${projectPrefix}/${relativePath}`
          : projectPrefix
        : allocateRelativeDir('projects', safeName, sourceId, usedDirs)
      return { candidate, repo, sourceId, name: safeName, relativePath, relativeDir }
    })

    for (const item of planned) {
      const pathKey = comparePath(item.candidate.path)
      usedPaths.add(pathKey)
      const key = `project:${project.id}:${item.sourceId}`
      entryPaths.set(key, item.candidate.path)
      if (multiRepo) {
        const skipRoots = new Set<string>()
        for (const other of candidates) {
          if (comparePath(other.path) !== pathKey) {
            skipRoots.add(comparePath(other.path))
          }
        }
        entrySkipRoots.set(key, skipRoots)
      }
      entries.push({
        key,
        kind: 'project',
        sourceId: item.sourceId,
        name: item.name,
        relativeDir: item.relativeDir,
        sourceProjectId: project.id,
        ...(multiRepo
          ? {
              sourceProjectName: projectName.length > 0 ? projectName : 'Project',
              sourceProjectBadgeColor: project.badgeColor || item.repo?.badgeColor || '#64748b',
              ...(projectIcon ? { sourceProjectRepoIcon: stripCredentialsDeep(projectIcon) } : {}),
              sourceProjectMultiRepo: true,
              ...(item.relativePath.length > 0 ? { projectRelativeDir: item.relativePath } : {})
            }
          : {}),
        repoKind: detectRepoKind(item.repo, item.candidate.path),
        badgeColor: item.repo?.badgeColor || project.badgeColor || '#64748b',
        ...(item.repo?.repoIcon
          ? { repoIcon: stripCredentialsDeep(item.repo.repoIcon) }
          : project.repoIcon
            ? { repoIcon: stripCredentialsDeep(project.repoIcon) }
            : {}),
        ...(projectGroupNameOf(groups, item.repo?.projectGroupId)
          ? { projectGroupName: projectGroupNameOf(groups, item.repo?.projectGroupId) }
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
  const dirBudget = { count: 0 }
  for (const entry of entries) {
    const projectPath = entryPaths.get(entry.key)
    if (!projectPath) {
      continue
    }
    const directories: string[] = []
    await walkProjectFiles(
      projectPath,
      entry.relativeDir,
      entry.key,
      files,
      directories,
      entrySkipRoots.get(entry.key) ?? new Set<string>(),
      dirBudget
    )
    if (directories.length > 0) {
      directories.sort((left, right) => left.localeCompare(right))
      entry.directories = directories
    }
  }
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
  return { entries, files }
}

async function walkProjectFiles(
  rootDir: string,
  relativeDir: string,
  entryKey: string,
  out: BotSyncSourceProjectFile[],
  outDirectories: string[],
  skipRoots: ReadonlySet<string>,
  dirBudget: { count: number }
): Promise<void> {
  const visit = async (absDir: string, relDir: string, depth: number): Promise<boolean> => {
    if (depth > MAX_PROJECT_DEPTH) {
      return true
    }
    const children = await readdir(absDir, { withFileTypes: true }).catch(() => null)
    if (!children) {
      return true
    }
    children.sort((left, right) => left.name.localeCompare(right.name))
    let hasContent = false
    for (const child of children) {
      if (child.isSymbolicLink() || SKIPPED_NAMES.has(child.name)) {
        continue
      }
      const abs = join(absDir, child.name)
      const rel = relDir ? `${relDir}/${child.name}` : child.name
      if (child.isDirectory()) {
        if (skipRoots.has(comparePath(abs))) {
          hasContent = true
          continue
        }
        const childHasContent = await visit(abs, rel, depth + 1)
        if (!childHasContent) {
          if (dirBudget.count >= BOT_SYNC_MAX_PROJECT_DIRS) {
            throw new BotSyncError(
              'bot_sync_too_large',
              'This bot’s projects have too many folders to sync in one pass.'
            )
          }
          dirBudget.count += 1
          outDirectories.push(rel)
        }
        hasContent = true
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
      out.push({
        entryKey,
        relativePath: `${relativeDir}/${rel}`,
        sourcePath: abs,
        size: stats.size
      })
      hasContent = true
    }
    return hasContent
  }
  await visit(rootDir, '', 0)
}
