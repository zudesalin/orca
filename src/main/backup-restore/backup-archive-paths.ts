import { BackupRestoreError } from './backup-restore-errors'

export const BACKUP_ROOT_DATABASE_FILES = [
  'orchestration.db',
  'agent-session-domain.db',
  'bot-items.sqlite',
  'bot-work.sqlite'
] as const
export type BackupRootDatabaseFile = (typeof BACKUP_ROOT_DATABASE_FILES)[number]

export const BACKUP_PROFILE_DATA_FILE = 'orca-data.json'
export const BACKUP_PROFILE_DATABASE_FILE = 'profile-state.db'

export const BOT_HOME_ALLOWLIST_FILES = ['SOUL.md', 'MEMORY.md', 'bot.json', 'avatar.png'] as const
export const BOT_MEMORY_DIRECTORY_NAME = 'memory'
export const BOT_MEMORY_EXTENSIONS = ['.md', '.markdown', '.txt'] as const

export const BACKUP_DATA_DIRECTORIES = ['agent-session-attachments', 'bot-memory-history'] as const

const MAX_SEGMENT_BYTES = 240
const MAX_ARCHIVE_PATH_BYTES = 1024
const WINDOWS_RESERVED_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) {
      return true
    }
  }
  return false
}

export function isSafeArchiveSegment(segment: string): boolean {
  if (!segment || segment === '.' || segment === '..') {
    return false
  }
  if (segment.includes('/') || segment.includes('\\') || segment.includes(':')) {
    return false
  }
  if (hasControlCharacter(segment)) {
    return false
  }
  if (segment.endsWith('.') || segment.endsWith(' ')) {
    return false
  }
  if (WINDOWS_RESERVED_NAME.test(segment)) {
    return false
  }
  return Buffer.byteLength(segment, 'utf8') <= MAX_SEGMENT_BYTES
}

/** Internal archive paths are strictly POSIX-relative and must stay portable across Windows and Linux. */
export function validateArchiveEntryPath(path: string): string[] {
  if (
    !path ||
    Buffer.byteLength(path, 'utf8') > MAX_ARCHIVE_PATH_BYTES ||
    path.startsWith('/') ||
    path.includes('\\') ||
    hasControlCharacter(path)
  ) {
    throw new BackupRestoreError('unsafe-path', path)
  }
  const segments = path.split('/')
  if (segments.some((segment) => !isSafeArchiveSegment(segment))) {
    throw new BackupRestoreError('unsafe-path', path)
  }
  return segments
}

export function isAllowedBotHomeRelativePath(relativePath: string): boolean {
  const segments = relativePath.split('/')
  if (segments.some((segment) => !isSafeArchiveSegment(segment))) {
    return false
  }
  if (segments.length === 1) {
    return BOT_HOME_ALLOWLIST_FILES.some((file) => file === segments[0])
  }
  if (segments[0] !== BOT_MEMORY_DIRECTORY_NAME || segments.length < 2) {
    return false
  }
  const fileName = segments.at(-1) ?? ''
  const lower = fileName.toLowerCase()
  return BOT_MEMORY_EXTENSIONS.some((extension) => lower.endsWith(extension))
}

export function isAllowedBackupPayloadPath(path: string): boolean {
  if (!path.startsWith('payload/')) {
    return false
  }
  const rest = path.slice('payload/'.length)
  if (
    rest === `profile/${BACKUP_PROFILE_DATA_FILE}` ||
    rest === `profile/${BACKUP_PROFILE_DATABASE_FILE}`
  ) {
    return true
  }
  if (rest.startsWith('data/')) {
    const dataPath = rest.slice('data/'.length)
    if (BACKUP_ROOT_DATABASE_FILES.some((file) => file === dataPath)) {
      return true
    }
    for (const directory of BACKUP_DATA_DIRECTORIES) {
      if (dataPath.startsWith(`${directory}/`)) {
        const nested = dataPath.slice(directory.length + 1)
        const segments = nested.split('/')
        return (
          nested.length > 0 &&
          segments.every((segment) => segment.length > 0 && isSafeArchiveSegment(segment))
        )
      }
    }
    return false
  }
  if (rest.startsWith('bots/')) {
    const parts = rest.slice('bots/'.length).split('/')
    if (parts.length < 2 || !isSafeArchiveSegment(parts[0])) {
      return false
    }
    return isAllowedBotHomeRelativePath(parts.slice(1).join('/'))
  }
  return false
}

export function assertAllowedBackupPayloadPath(path: string): void {
  validateArchiveEntryPath(path)
  if (!isAllowedBackupPayloadPath(path)) {
    throw new BackupRestoreError('disallowed-entry', path)
  }
}

export function assertAllowedArchiveEntryName(name: string): void {
  validateArchiveEntryPath(name)
  if (name === 'manifest.json') {
    return
  }
  if (!isAllowedBackupPayloadPath(name)) {
    throw new BackupRestoreError('disallowed-entry', name)
  }
}

export function payloadPath(relativePath: string): string {
  const archivePath = `payload/${relativePath}`
  assertAllowedBackupPayloadPath(archivePath)
  return archivePath
}
