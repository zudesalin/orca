import { existsSync, readFileSync, statSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type {
  BackupMissingPathEntry,
  BackupRelocatePathParams,
  BackupRelocatePathResult
} from '../../shared/backup-restore/backup-restore-contract'
import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import { openProfileStateDatabaseReadOnly } from '../persistence/profile-state/database/profile-state-database'
import { readProfileStateParsedSnapshot } from '../persistence/profile-state/documents/profile-state-documents'
import { resolveActiveProfile, type ActiveProfileLocation } from './backup-restore-paths'
import { isRecord } from './backup-restore-value'

type PathRelocationRuntime = {
  updateFolderWorkspace(
    folderWorkspaceId: string,
    updates: { folderPath: string }
  ): Promise<unknown> | unknown
  updateProjectHostSetup(args: {
    setupId: string
    hostId?: ExecutionHostId
    updates: { path: string }
  }): Promise<unknown>
}

function defaultIsDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function readProfileState(profile: ActiveProfileLocation): Record<string, unknown> {
  if (existsSync(profile.databaseFile)) {
    try {
      const opened = openProfileStateDatabaseReadOnly(profile.databaseFile, profile.profileId)
      try {
        return readProfileStateParsedSnapshot(opened.db).state as Record<string, unknown>
      } finally {
        opened.db.close()
      }
    } catch {
      // Fall back to the legacy JSON when the database cannot be read.
    }
  }
  if (existsSync(profile.dataFile)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(profile.dataFile, 'utf-8'))
      if (isRecord(parsed)) {
        return parsed
      }
    } catch {
      // An unreadable profile has no missing paths we can safely report.
    }
  }
  return {}
}

function isLocalFolderWorkspace(entry: Record<string, unknown>): boolean {
  if (typeof entry.connectionId === 'string' && entry.connectionId.trim().length > 0) {
    return false
  }
  return (
    entry.executionHostId === undefined ||
    entry.executionHostId === null ||
    entry.executionHostId === 'local'
  )
}

function isLocalProjectSetup(entry: Record<string, unknown>): boolean {
  if (typeof entry.connectionId === 'string' && entry.connectionId.trim().length > 0) {
    return false
  }
  return entry.hostId === undefined || entry.hostId === 'local'
}

function labelFrom(entry: Record<string, unknown>, path: string): string {
  const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : ''
  const displayName =
    typeof entry.displayName === 'string' && entry.displayName.trim()
      ? entry.displayName.trim()
      : ''
  if (displayName) {
    return displayName
  }
  if (name) {
    return name
  }
  return basename(path.replace(/[\\/]+$/u, '')) || path
}

export function findMissingLocalPathsFromState(
  state: Record<string, unknown>,
  options: { isDirectory?: (path: string) => boolean } = {}
): BackupMissingPathEntry[] {
  const isDirectory = options.isDirectory ?? defaultIsDirectory
  const entries: BackupMissingPathEntry[] = []
  const seen = new Set<string>()
  const pushEntry = (entry: BackupMissingPathEntry) => {
    const key = `${entry.kind}\u0000${entry.hostId ?? ''}\u0000${entry.id}`
    if (seen.has(key)) {
      return
    }
    const path = entry.path.trim()
    if (!path || isDirectory(path)) {
      return
    }
    seen.add(key)
    entries.push({ ...entry, path })
  }

  const folderWorkspaces = Array.isArray(state.folderWorkspaces) ? state.folderWorkspaces : []
  for (const candidate of folderWorkspaces) {
    if (!isRecord(candidate) || !isLocalFolderWorkspace(candidate)) {
      continue
    }
    const id = typeof candidate.id === 'string' ? candidate.id : ''
    const path = typeof candidate.folderPath === 'string' ? candidate.folderPath : ''
    if (!id || !path) {
      continue
    }
    pushEntry({
      kind: 'folderWorkspace',
      id,
      name: labelFrom(candidate, path),
      path
    })
  }

  const projectHostSetups = Array.isArray(state.projectHostSetups) ? state.projectHostSetups : []
  for (const candidate of projectHostSetups) {
    if (!isRecord(candidate) || !isLocalProjectSetup(candidate)) {
      continue
    }
    const id = typeof candidate.id === 'string' ? candidate.id : ''
    const path = typeof candidate.path === 'string' ? candidate.path : ''
    if (!id || !path) {
      continue
    }
    const entry: BackupMissingPathEntry = {
      kind: 'projectHostSetup',
      id,
      name: labelFrom(candidate, path),
      path
    }
    if (typeof candidate.hostId === 'string') {
      entry.hostId = candidate.hostId
    }
    if (candidate.kind === 'git' || candidate.kind === 'folder') {
      entry.targetKind = candidate.kind
    }
    pushEntry(entry)
  }

  return entries.sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  )
}

export function detectMissingLocalPaths(options: {
  userDataPath: string
  profile?: ActiveProfileLocation
  isDirectory?: (path: string) => boolean
}): BackupMissingPathEntry[] {
  const profile = options.profile ?? resolveActiveProfile(options.userDataPath)
  const state = readProfileState(profile)
  return findMissingLocalPathsFromState(state, { isDirectory: options.isDirectory })
}

export function validateRelocatableDirectory(path: string): string {
  const trimmed = path.trim()
  if (!trimmed || !isAbsolute(trimmed)) {
    throw new Error('Choose an absolute folder path on this computer.')
  }
  if (!defaultIsDirectory(trimmed)) {
    throw new Error('The selected folder does not exist or is not a directory.')
  }
  return trimmed
}

export async function relocateBackupMissingPath(
  runtime: PathRelocationRuntime,
  params: BackupRelocatePathParams
): Promise<BackupRelocatePathResult> {
  const path = validateRelocatableDirectory(params.path)
  if (params.kind === 'folderWorkspace') {
    const updated = await runtime.updateFolderWorkspace(params.id, { folderPath: path })
    if (!updated) {
      throw new Error('Workspace not found.')
    }
  } else {
    if (params.hostId !== undefined && params.hostId !== 'local') {
      throw new Error('Only folders on this computer can be relocated.')
    }
    await runtime.updateProjectHostSetup(
      params.hostId === 'local'
        ? { setupId: params.id, hostId: 'local', updates: { path } }
        : { setupId: params.id, updates: { path } }
    )
  }
  return { kind: params.kind, id: params.id, path }
}
