import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile, lstat, mkdir, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BOT_SYNC_MAX_CONFLICTS,
  BOT_SYNC_PROJECT_CHUNK_BYTES,
  BotSyncProjectBeginParams,
  type BotSyncProjectBeginChunkParams,
  type BotSyncProjectBeginChunkResult,
  type BotSyncProjectBeginResult,
  type BotSyncProjectChunkParams,
  type BotSyncProjectChunkResult,
  type BotSyncProjectEntry,
  type BotSyncProjectFilesParams,
  type BotSyncProjectFilesResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { Repo } from '../../shared/repository/repo-types'
import { BotSyncError } from './bot-sync-error'
import { receiveBotSyncJsonChunk } from './bot-sync-chunked-json'
import {
  addConflict,
  buildRepo,
  comparePath,
  ensureProjectGroup,
  ensureSafeParentDirs,
  isMissing,
  rememberTargetDir,
  resolveInside,
  resolveTargetRoot,
  targetInstallationId,
  type BotSyncTargetProjectDeps
} from './bot-sync-projects-target-helpers'
import {
  resolveTargetProjectMapping,
  type TargetProjectEntry
} from './bot-sync-projects-target-projects'

export type { BotSyncTargetProjectDeps } from './bot-sync-projects-target-helpers'
export { readBotSyncTargetInfo } from './bot-sync-projects-target-helpers'

type BeginStats = {
  projects: { added: number; skipped: number }
  workspaces: { added: number; skipped: number }
  projectDirs: { added: number; skipped: number }
}

async function applyEntryDirectories(args: {
  root: string
  entry: BotSyncProjectEntry
  entryResolved: { path: string; segments: string[] }
  dryRun: boolean
  stats: BeginStats
  conflicts: string[]
}): Promise<void> {
  const directories = args.entry.directories
  if (!directories || directories.length === 0) {
    return
  }
  for (const rawDir of directories) {
    const label = `${args.entry.relativeDir}/${rawDir}`
    const resolvedDir = resolveInside(args.entryResolved.path, rawDir)
    if (!resolvedDir) {
      args.stats.projectDirs.skipped += 1
      addConflict(args.conflicts, `dir:${label} (invalid path)`)
      continue
    }
    const exists = !(await isMissing(resolvedDir.path))
    if (exists) {
      args.stats.projectDirs.skipped += 1
      addConflict(args.conflicts, `dir:${label} (kept existing)`)
      continue
    }
    if (args.dryRun) {
      args.stats.projectDirs.added += 1
      continue
    }
    const safe = await ensureSafeParentDirs(args.root, [
      ...args.entryResolved.segments,
      ...resolvedDir.segments
    ])
    if (!safe) {
      args.stats.projectDirs.skipped += 1
      addConflict(args.conflicts, `dir:${label} (blocked)`)
      continue
    }
    args.stats.projectDirs.added += 1
  }
}

export async function beginBotSyncProjects(
  deps: BotSyncTargetProjectDeps,
  params: BotSyncProjectBeginParams
): Promise<BotSyncProjectBeginResult> {
  const store = deps.store
  const root = resolveTargetRoot(params.targetRoot)
  const dryRun = params.dryRun
  const conflicts: string[] = []
  const entries: BotSyncProjectBeginResult['entries'] = []
  const projectMappings: BotSyncProjectBeginResult['projectMappings'] = []
  const projectGroups = new Map<string, TargetProjectEntry[]>()
  const stats: BeginStats = {
    projects: { added: 0, skipped: 0 },
    workspaces: { added: 0, skipped: 0 },
    projectDirs: { added: 0, skipped: 0 }
  }

  const bots = store?.getBots?.() ?? []
  const targetBotExists = bots.some(
    (bot) => bot.id === params.target.botId && bot.hostId === LOCAL_EXECUTION_HOST_ID
  )
  if (!targetBotExists && !params.target.createIfMissing) {
    throw new BotSyncError(
      'target_bot_missing',
      'The target bot does not exist on the target computer.'
    )
  }

  if (!dryRun) {
    const existingRoot = await lstat(root).catch(() => null)
    if (existingRoot && (!existingRoot.isDirectory() || existingRoot.isSymbolicLink())) {
      throw new BotSyncError(
        'bot_sync_target_dir_invalid',
        'The target folder is not a usable directory on the target computer.'
      )
    }
    await mkdir(root, { recursive: true })
  }

  const now = (deps.now ?? Date.now)()
  const seenRelativeDirs = new Set<string>()
  let installationId: string | null = null

  for (const entry of params.entries) {
    const resolved = resolveInside(root, entry.relativeDir)
    if (!resolved) {
      addConflict(conflicts, `${entry.kind}:${entry.name} (invalid folder path)`)
      if (entry.kind === 'project') {
        stats.projects.skipped += 1
      } else {
        stats.workspaces.skipped += 1
      }
      continue
    }
    if (seenRelativeDirs.has(resolved.path)) {
      addConflict(conflicts, `${entry.kind}:${entry.name} (duplicate folder path)`)
      if (entry.kind === 'project') {
        stats.projects.skipped += 1
      } else {
        stats.workspaces.skipped += 1
      }
      continue
    }
    seenRelativeDirs.add(resolved.path)

    if (entry.kind === 'project') {
      const repos = store?.getRepos?.() ?? []
      const existingRepo = repos.find(
        (repo) =>
          comparePath(repo.path) === comparePath(resolved.path) &&
          (repo.executionHostId ?? 'local') === LOCAL_EXECUTION_HOST_ID
      )
      if (existingRepo) {
        stats.projects.skipped += 1
        addConflict(conflicts, `project:${entry.name} (kept existing)`)
        entries.push({
          key: entry.key,
          kind: entry.kind,
          targetPath: resolved.path,
          status: 'existing'
        })
        if (entry.sourceProjectId) {
          const group = projectGroups.get(entry.sourceProjectId) ?? []
          group.push({ entry, repo: existingRepo })
          projectGroups.set(entry.sourceProjectId, group)
        }
        await applyEntryDirectories({
          root,
          entry,
          entryResolved: resolved,
          dryRun,
          stats,
          conflicts
        })
        continue
      }
      let targetRepo: Repo
      if (!dryRun) {
        if (!store?.addRepo) {
          throw new BotSyncError('target_store_unavailable', 'This computer cannot store projects.')
        }
        const usedIds = new Set(repos.map((repo) => repo.id))
        const repoId = usedIds.has(entry.sourceId) ? randomUUID() : entry.sourceId
        const projectGroupId = entry.projectGroupName
          ? ensureProjectGroup(store, entry.projectGroupName)
          : null
        const repo = buildRepo(entry, resolved.path, repoId, projectGroupId, now)
        store.addRepo(repo)
        targetRepo = repo
      } else {
        const plannedRepoId = repos.some((repo) => repo.id === entry.sourceId)
          ? `dry-${entry.sourceId}`
          : entry.sourceId
        targetRepo = buildRepo(entry, resolved.path, plannedRepoId, null, now)
      }
      if (entry.sourceProjectId) {
        const group = projectGroups.get(entry.sourceProjectId) ?? []
        group.push({ entry, repo: targetRepo })
        projectGroups.set(entry.sourceProjectId, group)
      }
      stats.projects.added += 1
      entries.push({
        key: entry.key,
        kind: entry.kind,
        targetPath: resolved.path,
        status: 'added'
      })
      await applyEntryDirectories({
        root,
        entry,
        entryResolved: resolved,
        dryRun,
        stats,
        conflicts
      })
      continue
    }

    const folderWorkspaces = store?.getFolderWorkspaces?.() ?? []
    const existingWorkspace = folderWorkspaces.find(
      (workspace) => comparePath(workspace.folderPath) === comparePath(resolved.path)
    )
    if (existingWorkspace) {
      stats.workspaces.skipped += 1
      addConflict(conflicts, `workspace:${entry.name} (kept existing)`)
      entries.push({
        key: entry.key,
        kind: entry.kind,
        targetPath: resolved.path,
        status: 'existing'
      })
      await applyEntryDirectories({
        root,
        entry,
        entryResolved: resolved,
        dryRun,
        stats,
        conflicts
      })
      continue
    }
    if (!dryRun) {
      if (!store?.createFolderWorkspace) {
        throw new BotSyncError('target_store_unavailable', 'This computer cannot store workspaces.')
      }
      const groupId = ensureProjectGroup(store, entry.projectGroupName ?? 'Bot workspaces')
      const workspaceId = folderWorkspaces.some((workspace) => workspace.id === entry.sourceId)
        ? undefined
        : entry.sourceId
      const created = store.createFolderWorkspace({
        ...(workspaceId ? { workspaceId } : {}),
        projectGroupId: groupId,
        name: entry.name,
        folderPath: resolved.path,
        ...(entry.createdWithAgent
          ? {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: source agent ids are TuiAgent slugs validated upstream; the store normalizes on write.
              createdWithAgent: entry.createdWithAgent as FolderWorkspace['createdWithAgent']
            }
          : {})
      })
      if (store.updateFolderWorkspace) {
        installationId ??= await targetInstallationId(
          deps.userDataDirectory?.() ?? deps.profileDirectory()
        )
        store.updateFolderWorkspace(created.id, {
          botOwner: {
            installationId,
            botId: params.target.botId,
            how: entry.botOwnerHow === 'handed-over' ? 'handed-over' : 'created'
          }
        })
      }
    }
    stats.workspaces.added += 1
    entries.push({
      key: entry.key,
      kind: entry.kind,
      targetPath: resolved.path,
      status: 'added'
    })
    await applyEntryDirectories({ root, entry, entryResolved: resolved, dryRun, stats, conflicts })
  }

  for (const [sourceProjectId, rawGroup] of projectGroups) {
    const mapping = resolveTargetProjectMapping({
      store,
      sourceProjectId,
      rawGroup,
      dryRun
    })
    if (mapping) {
      projectMappings.push(mapping)
    }
  }

  if (!dryRun && entries.some((entry) => entry.status === 'added')) {
    await rememberTargetDir(deps.profileDirectory(), params.sourceKey, root).catch(() => undefined)
  }

  return {
    protocolVersion: params.protocolVersion,
    dryRun,
    targetRoot: root,
    entries,
    projectMappings,
    stats,
    conflicts: conflicts.slice(0, BOT_SYNC_MAX_CONFLICTS)
  }
}

export async function receiveBotSyncProjectBeginChunk(
  deps: BotSyncTargetProjectDeps,
  params: BotSyncProjectBeginChunkParams
): Promise<BotSyncProjectBeginChunkResult> {
  return receiveBotSyncJsonChunk({
    kind: 'project-begin',
    params,
    apply: (payload) => {
      const parsed = BotSyncProjectBeginParams.safeParse(payload)
      if (!parsed.success) {
        throw new BotSyncError('bot_sync_failed', 'The project sync data was not valid.')
      }
      return beginBotSyncProjects(deps, parsed.data)
    }
  })
}

export async function checkBotSyncProjectFiles(
  deps: BotSyncTargetProjectDeps,
  params: BotSyncProjectFilesParams
): Promise<BotSyncProjectFilesResult> {
  void deps
  const root = resolveTargetRoot(params.targetRoot)
  const conflicts: string[] = []
  const missing: number[] = []
  let added = 0
  let skipped = 0
  let bytesAdded = 0
  let bytesSkipped = 0
  for (let index = 0; index < params.files.length; index += 1) {
    const file = params.files[index]!
    const resolved = resolveInside(root, file.relativePath)
    if (!resolved) {
      skipped += 1
      addConflict(conflicts, `file:${file.relativePath} (invalid path)`)
      continue
    }
    const exists = !(await isMissing(resolved.path))
    if (exists) {
      skipped += 1
      bytesSkipped += file.size
      addConflict(conflicts, `file:${file.relativePath} (kept existing)`)
      continue
    }
    missing.push(index)
    added += 1
    bytesAdded += file.size
  }
  return {
    protocolVersion: params.protocolVersion,
    missing,
    added,
    skipped,
    bytesAdded,
    bytesSkipped,
    conflicts: conflicts.slice(0, BOT_SYNC_MAX_CONFLICTS)
  }
}

function chunkStagingDir(root: string, requestId: string): string {
  const rootKey = createHash('sha256').update(root).digest('hex').slice(0, 16)
  const runKey = createHash('sha256').update(requestId).digest('hex').slice(0, 16)
  return join(tmpdir(), 'orca-bot-sync-chunks', rootKey, runKey)
}

export async function receiveBotSyncProjectChunk(
  deps: BotSyncTargetProjectDeps,
  params: BotSyncProjectChunkParams
): Promise<BotSyncProjectChunkResult> {
  void deps
  const root = resolveTargetRoot(params.targetRoot)
  const resolved = resolveInside(root, params.relativePath)
  if (!resolved) {
    throw new BotSyncError(
      'bot_sync_target_dir_invalid',
      'A project file path is not safe on the target computer.'
    )
  }
  if (params.offset !== params.chunkIndex * BOT_SYNC_PROJECT_CHUNK_BYTES) {
    throw new BotSyncError('bot_sync_failed', 'A project file chunk arrived out of order.')
  }
  const data = Buffer.from(params.data, 'base64')
  if (params.offset + data.length > params.totalBytes) {
    throw new BotSyncError('bot_sync_failed', 'A project file chunk exceeded its declared size.')
  }
  if (!params.final && data.length !== BOT_SYNC_PROJECT_CHUNK_BYTES) {
    throw new BotSyncError('bot_sync_failed', 'A project file chunk had an unexpected size.')
  }
  if (params.final && data.length !== params.totalBytes - params.offset) {
    throw new BotSyncError('bot_sync_failed', 'A project file ended with an unexpected size.')
  }
  const staging = chunkStagingDir(root, params.requestId)
  const digest = createHash('sha256').update(resolved.path).digest('hex')
  const tempFile = join(staging, `${digest}.part`)
  await mkdir(staging, { recursive: true })
  const handle = await open(tempFile, params.chunkIndex === 0 ? 'w' : 'r+')
  try {
    if (params.chunkIndex === 0) {
      await handle.truncate(0)
    }
    if (data.length > 0) {
      await handle.write(data, 0, data.length, params.offset)
    }
  } finally {
    await handle.close()
  }
  if (!params.final) {
    return {
      protocolVersion: params.protocolVersion,
      written: false,
      skipped: false,
      bytes: 0
    }
  }
  const cleanup = async (): Promise<void> => {
    await rm(tempFile, { force: true }).catch(() => undefined)
    const runDir = dirname(tempFile)
    await rm(runDir, { force: false }).catch(() => undefined)
    await rm(dirname(runDir), { force: false }).catch(() => undefined)
  }
  const parentSafe = await ensureSafeParentDirs(root, resolved.segments.slice(0, -1))
  if (!parentSafe) {
    await cleanup()
    return {
      protocolVersion: params.protocolVersion,
      written: false,
      skipped: true,
      bytes: 0,
      reason: 'unsafe-parent'
    }
  }
  if (!(await isMissing(resolved.path))) {
    await cleanup()
    return {
      protocolVersion: params.protocolVersion,
      written: false,
      skipped: true,
      bytes: 0,
      reason: 'exists'
    }
  }
  try {
    await copyFile(tempFile, resolved.path, fsConstants.COPYFILE_EXCL)
    await cleanup()
    return {
      protocolVersion: params.protocolVersion,
      written: true,
      skipped: false,
      bytes: params.totalBytes
    }
  } catch (error) {
    await cleanup()
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
      return {
        protocolVersion: params.protocolVersion,
        written: false,
        skipped: true,
        bytes: 0,
        reason: 'exists'
      }
    }
    return {
      protocolVersion: params.protocolVersion,
      written: false,
      skipped: true,
      bytes: 0,
      reason: 'write-failed'
    }
  }
}
