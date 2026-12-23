import type { Bot } from '../bot-types'
import type { Project } from '../project/project-types'
import type { WorktreeMeta } from '../worktree/meta-types'
import { stripCredentialsDeep } from './computer-sync-credentials'

/**
 * What leaves this computer, and what never does. Kept in one file so the sync core, adapters and
 * tests agree on one boundary.
 */

/** Bot fields that describe this computer's copy: local ids, session pointers and server-issued grants. */
export const BOT_LOCAL_ONLY_KEYS = [
  'hostId',
  // The slug of the home folder under this computer's bots root; a receiver picks its own free name.
  'folder',
  'folderWorkspaceId',
  'chatSessionId',
  'chatStartedAt',
  'handedPairedWorkspaces',
  'googleAccounts',
  'itemsSeen',
  'itemsCleared',
  'shares',
  'acceptedOffers',
  'offerAnswers',
  'remoteOfferKickoff'
] as const

const BOT_LOCAL_ONLY = new Set<string>(BOT_LOCAL_ONLY_KEYS)

export type SyncedBotPayload = Omit<Bot, (typeof BOT_LOCAL_ONLY_KEYS)[number]> & {
  id: string
}

export function botSyncKey(id: string): string {
  return `bot:${id}`
}

export function parseBotSyncKey(key: string): string | null {
  return key.startsWith('bot:') && key.length > 4 ? key.slice(4) : null
}

/** Drops local-only fields and any credentials embedded in URL-shaped strings. */
export function sanitizeBotForSync(bot: Bot | Record<string, unknown>): SyncedBotPayload | null {
  const source = bot as Record<string, unknown>
  const id = source.id
  const name = source.name
  const folder = source.folder
  if (typeof id !== 'string' || id.length === 0 || typeof name !== 'string') {
    return null
  }
  if (
    folder !== undefined &&
    (typeof folder !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(folder))
  ) {
    return null
  }
  const payload: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (BOT_LOCAL_ONLY.has(key) || value === undefined) {
      continue
    }
    payload[key] = stripCredentialsDeep(value)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotSchema re-validates every field before use; this is the already-stored record minus local-only keys.
  return payload as SyncedBotPayload
}

/** Remote bot payload merged over the local bot; null when the payload is not a usable bot record. */
export function mergeBotPayload(
  local: Bot | null,
  payload: unknown
): Record<string, unknown> | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const synced = sanitizeBotForSync(payload as Record<string, unknown>)
  if (!synced) {
    return null
  }
  const base: Record<string, unknown> = local
    ? { ...(local as unknown as Record<string, unknown>) }
    : {}
  return { ...base, ...synced }
}

export type SyncedProjectPayload = {
  id: string
  displayName: string
  badgeColor: string
  repoIcon?: Project['repoIcon']
  shortCode?: string
}

export function projectSyncKey(id: string): string {
  return `project:${id}`
}

export function parseProjectSyncKey(key: string): string | null {
  return key.startsWith('project:') && key.length > 8 ? key.slice(8) : null
}

/** Project names and badges only; remotes are reduced to their credential-free identity in the key. */
export function sanitizeProjectForSync(project: Project): SyncedProjectPayload | null {
  if (typeof project.id !== 'string' || project.id.length === 0) {
    return null
  }
  if (typeof project.displayName !== 'string') {
    return null
  }
  return {
    id: project.id,
    displayName: project.displayName,
    badgeColor: typeof project.badgeColor === 'string' ? project.badgeColor : '#737373',
    ...(project.repoIcon
      ? { repoIcon: stripCredentialsDeep(project.repoIcon) as Project['repoIcon'] }
      : {}),
    ...(typeof project.shortCode === 'string' && project.shortCode.length > 0
      ? { shortCode: project.shortCode }
      : {})
  }
}

export function worktreeSyncKey(instanceId: string): string {
  return `worktree:${instanceId}`
}

export function parseWorktreeSyncKey(key: string): string | null {
  return key.startsWith('worktree:') && key.length > 9 ? key.slice(9) : null
}

export type SyncedWorktreePayload = {
  instanceId: string
  displayName: string
  displayNameIsPinned?: boolean
  comment: string
  linkedIssue: number | null
  linkedPR: number | null
  suppressedGitHubPR?: number | null
  linkedLinearIssue: string | null
  isPinned: boolean
  sortOrder: number
  manualOrder?: number
  workspaceStatus?: WorktreeMeta['workspaceStatus']
}

/**
 * Workspace naming and organisation metadata, keyed by instance id because absolute paths differ
 * between computers. Archive/checkout state stays local: archiving may remove files on disk.
 */
export function sanitizeWorktreeMetaForSync(
  meta: WorktreeMeta,
  instanceId: string
): SyncedWorktreePayload | null {
  if (typeof instanceId !== 'string' || instanceId.length === 0) {
    return null
  }
  const payload: SyncedWorktreePayload = {
    instanceId,
    displayName: typeof meta.displayName === 'string' ? meta.displayName : '',
    comment: typeof meta.comment === 'string' ? meta.comment : '',
    linkedIssue: typeof meta.linkedIssue === 'number' ? meta.linkedIssue : null,
    linkedPR: typeof meta.linkedPR === 'number' ? meta.linkedPR : null,
    linkedLinearIssue: typeof meta.linkedLinearIssue === 'string' ? meta.linkedLinearIssue : null,
    isPinned: meta.isPinned === true,
    sortOrder: typeof meta.sortOrder === 'number' ? meta.sortOrder : 0
  }
  if (meta.displayNameIsPinned !== undefined) {
    payload.displayNameIsPinned = meta.displayNameIsPinned
  }
  if (meta.suppressedGitHubPR !== undefined) {
    payload.suppressedGitHubPR = meta.suppressedGitHubPR
  }
  if (typeof meta.manualOrder === 'number') {
    payload.manualOrder = meta.manualOrder
  }
  if (meta.workspaceStatus !== undefined) {
    payload.workspaceStatus = meta.workspaceStatus
  }
  return payload
}

export const BOT_HOME_TOP_LEVEL_FILES = ['SOUL.md', 'MEMORY.md'] as const
export const BOT_HOME_MEMORY_DIR = 'memory'
export const BOT_HOME_MAX_FILE_BYTES = 256 * 1024
const BOT_HOME_MAX_DEPTH = 4
const BOT_HOME_SEGMENT = /^[A-Za-z0-9._-]+$/u

export function botHomeSyncKey(botId: string, relativePath: string): string {
  return `bot-home:${botId}:${relativePath}`
}

export function parseBotHomeSyncKey(key: string): { botId: string; relativePath: string } | null {
  if (!key.startsWith('bot-home:')) {
    return null
  }
  const rest = key.slice('bot-home:'.length)
  const separator = rest.indexOf(':')
  if (separator <= 0) {
    return null
  }
  const botId = rest.slice(0, separator)
  const relativePath = rest.slice(separator + 1)
  return { botId, relativePath }
}

/** Only SOUL.md, MEMORY.md and Markdown notes under memory/ travel; no traversal, no binaries. */
export function isSyncableBotHomePath(relativePath: string): boolean {
  if (typeof relativePath !== 'string' || relativePath.length === 0 || relativePath.length > 400) {
    return false
  }
  if (relativePath.includes('\\') || relativePath.includes('\0')) {
    return false
  }
  if (relativePath.startsWith('/') || /^[A-Za-z]:/u.test(relativePath)) {
    return false
  }
  const segments = relativePath.split('/')
  if (segments.some((segment) => !BOT_HOME_SEGMENT.test(segment))) {
    return false
  }
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    return false
  }
  if (segments.length === 1) {
    return (BOT_HOME_TOP_LEVEL_FILES as readonly string[]).includes(segments[0]!)
  }
  if (segments[0] !== BOT_HOME_MEMORY_DIR) {
    return false
  }
  if (segments.length < 2 || segments.length > BOT_HOME_MAX_DEPTH + 1) {
    return false
  }
  return segments.at(-1)!.toLowerCase().endsWith('.md')
}

export function itemSyncKey(uid: string): string {
  return `item:${uid}`
}

export function parseItemSyncKey(key: string): string | null {
  return key.startsWith('item:') && key.length > 5 ? key.slice(5) : null
}
