import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve, sep } from 'node:path'
import {
  BOT_SYNC_MAX_CONFLICTS,
  type BotSyncProjectEntry,
  type BotSyncTargetInfoParams,
  type BotSyncTargetInfoResult
} from '../../shared/computer-sync/bot-sync-protocol'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { getDefaultWorkspaceDir } from '../../shared/orca-profiles/constants'
import { getProjectIdentityKey } from '../../shared/project/host-setup/project-host-setup-projection'
import type { Repo } from '../../shared/repository/repo-types'
import {
  knownHostInstallationId,
  loadOrCreateHostInstallationId
} from '../runtime/hosts/platform-probe/host-descriptor'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { BotSyncError } from './bot-sync-error'

export type BotSyncTargetProjectDeps = {
  store: RuntimeStore | null
  profileDirectory: () => string
  /** Where host-installation.json lives; defaults to profileDirectory in fixtures. */
  userDataDirectory?: () => string
  now?: () => number
}

type TargetDirState = { rememberedDirs?: Record<string, string> }

const TARGET_STATE_FILE = 'bot-sync-target-state.json'
const MAX_PROJECT_DEPTH = 128

export function comparePath(path: string): string {
  return resolve(path).replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

export function resolveTargetRoot(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) {
    throw new BotSyncError('bot_sync_target_dir_invalid', 'Choose a folder on the target computer.')
  }
  if (!isAbsolute(trimmed)) {
    throw new BotSyncError(
      'bot_sync_target_dir_invalid',
      'The target folder must be an absolute path on the target computer.'
    )
  }
  return resolve(trimmed)
}

function splitSafeRelative(relative: string): string[] | null {
  if (
    !relative ||
    relative.length > 1024 ||
    relative.includes('\0') ||
    relative.includes('\\') ||
    relative.startsWith('/') ||
    /^[A-Za-z]:/u.test(relative)
  ) {
    return null
  }
  const segments = relative.split('/')
  if (segments.length === 0 || segments.length > MAX_PROJECT_DEPTH) {
    return null
  }
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null
  }
  return segments
}

export function resolveInside(
  root: string,
  relative: string
): { path: string; segments: string[] } | null {
  const segments = splitSafeRelative(relative)
  if (!segments) {
    return null
  }
  const path = resolve(root, ...segments)
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  if (path !== root && !path.startsWith(prefix)) {
    return null
  }
  return { path, segments }
}

export async function isMissing(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
  }
}

export async function ensureSafeParentDirs(
  root: string,
  segments: readonly string[]
): Promise<boolean> {
  let current = root
  for (const segment of segments) {
    current = join(current, segment)
    const stats = await lstat(current).catch(() => null)
    if (!stats) {
      const created = await mkdir(current).then(
        () => true,
        (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
      )
      if (!created) {
        return false
      }
      continue
    }
    if (stats.isSymbolicLink() || !stats.isDirectory()) {
      return false
    }
  }
  return true
}

function defaultTargetDir(store: RuntimeStore | null): string {
  const settings = store?.getSettings?.() as { workspaceDir?: unknown } | undefined
  const workspaceDir =
    typeof settings?.workspaceDir === 'string' ? settings.workspaceDir.trim() : ''
  return workspaceDir.length > 0 ? workspaceDir : getDefaultWorkspaceDir(homedir())
}

async function readTargetState(profileDirectory: string): Promise<TargetDirState> {
  try {
    const raw = await readFile(join(profileDirectory, TARGET_STATE_FILE), 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null ? (parsed as TargetDirState) : {}
  } catch {
    return {}
  }
}

export async function rememberTargetDir(
  profileDirectory: string,
  sourceKey: string,
  targetRoot: string
): Promise<void> {
  const state = await readTargetState(profileDirectory)
  const next: TargetDirState = {
    ...state,
    rememberedDirs: { ...state.rememberedDirs, [sourceKey]: targetRoot }
  }
  await writeFile(join(profileDirectory, TARGET_STATE_FILE), `${JSON.stringify(next)}\n`, 'utf8')
}

export async function targetInstallationId(profileDirectory: string): Promise<string> {
  return (
    knownHostInstallationId(profileDirectory) ??
    (await loadOrCreateHostInstallationId(profileDirectory).catch(() => 'local'))
  )
}

export function ensureProjectGroup(store: RuntimeStore, name: string): string {
  const existing = (store.getProjectGroups?.() ?? []).find(
    (group) => group.name === name && !group.connectionId
  )
  if (existing) {
    return existing.id
  }
  if (!store.createProjectGroup) {
    throw new BotSyncError('target_store_unavailable', 'This computer cannot store projects.')
  }
  const created = store.createProjectGroup({
    name: name.slice(0, 200) || 'Bot workspaces',
    parentPath: null,
    createdFrom: 'manual'
  })
  return created.id
}

export function projectIdForRepo(store: RuntimeStore, repo: Repo): string {
  const project = (store.getProjects?.() ?? []).find((candidate) =>
    (candidate.sourceRepoIds ?? []).includes(repo.id)
  )
  return project?.id ?? getProjectIdentityKey(repo)
}

export function buildRepo(
  entry: BotSyncProjectEntry,
  targetPath: string,
  repoId: string,
  projectGroupId: string | null,
  now: number
): Repo {
  const repo: Repo = {
    id: repoId,
    path: targetPath,
    displayName: entry.name,
    badgeColor: entry.badgeColor ?? '#64748b',
    addedAt: now,
    kind: entry.repoKind ?? 'folder',
    connectionId: null,
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    projectHostSetupMethod: 'imported-existing-folder',
    ...(projectGroupId ? { projectGroupId } : {})
  }
  if (entry.repoIcon !== undefined) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repoIcon was credential-stripped at the source and is stored opaquely as the repo appearance value.
    repo.repoIcon = entry.repoIcon as Repo['repoIcon']
  }
  return repo
}

export function addConflict(conflicts: string[], message: string): void {
  if (conflicts.length < BOT_SYNC_MAX_CONFLICTS) {
    conflicts.push(message.slice(0, 300))
  }
}

export async function readBotSyncTargetInfo(
  deps: BotSyncTargetProjectDeps,
  params: BotSyncTargetInfoParams
): Promise<BotSyncTargetInfoResult> {
  const profileDirectory = deps.profileDirectory()
  const state = await readTargetState(profileDirectory)
  const remembered = state.rememberedDirs?.[params.sourceKey]
  return {
    protocolVersion: params.protocolVersion,
    defaultDir: defaultTargetDir(deps.store),
    rememberedDir: typeof remembered === 'string' && remembered.length > 0 ? remembered : null
  }
}
