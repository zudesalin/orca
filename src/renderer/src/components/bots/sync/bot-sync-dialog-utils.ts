import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotSyncHost,
  BotSyncScopes,
  BotSyncStats
} from '../../../../../shared/computer-sync/bot-sync-protocol'

export type ResolvedTarget = {
  botId: string
  botName: string
  createIfMissing: boolean
}

export type TargetOption = {
  key: string
  botId: string
  botName: string
  kind: 'same' | 'other' | 'create'
}

export const TARGET_CREATE_KEY = 'create'
export const TARGET_SAME_KEY = 'same'

export function defaultTargetKey(host: BotSyncHost, sourceBotId: string): string | null {
  if (!host.online) {
    return null
  }
  return host.bots.some((bot) => bot.id === sourceBotId) ? TARGET_SAME_KEY : TARGET_CREATE_KEY
}

export function targetOptions(host: BotSyncHost, source: Bot): TargetOption[] {
  const options: TargetOption[] = host.bots.map((bot) => ({
    key: bot.id === source.id ? TARGET_SAME_KEY : `bot:${bot.id}`,
    botId: bot.id,
    botName: bot.name,
    kind: bot.id === source.id ? 'same' : 'other'
  }))
  options.sort((a, b) => Number(b.kind === 'same') - Number(a.kind === 'same'))
  if (!options.some((option) => option.kind === 'same')) {
    options.push({
      key: TARGET_CREATE_KEY,
      botId: source.id,
      botName: source.name,
      kind: 'create'
    })
  }
  return options
}

export function resolveTarget(
  host: BotSyncHost,
  targetKey: string | null,
  source: Bot
): ResolvedTarget | null {
  if (targetKey === TARGET_CREATE_KEY) {
    return { botId: source.id, botName: source.name, createIfMissing: true }
  }
  if (targetKey === null) {
    return null
  }
  const options = targetOptions(host, source)
  const picked = options.find((option) => option.key === targetKey)
  if (!picked || picked.kind === 'create') {
    return null
  }
  return { botId: picked.botId, botName: picked.botName, createIfMissing: false }
}

export function hasAnyScope(scopes: BotSyncScopes): boolean {
  return scopes.conversations || scopes.botConfig || scopes.items || scopes.projects
}

export function totalAdded(stats: BotSyncStats): number {
  return (
    stats.sessions.added +
    stats.messages.added +
    stats.files.added +
    stats.config.added +
    stats.items.added +
    stats.projects.added +
    stats.workspaces.added +
    stats.projectDirs.added +
    stats.projectFiles.added
  )
}

export function totalSkipped(stats: BotSyncStats): number {
  return (
    stats.sessions.skipped +
    stats.messages.skipped +
    stats.files.skipped +
    stats.config.skipped +
    stats.items.skipped +
    stats.projects.skipped +
    stats.workspaces.skipped +
    stats.projectDirs.skipped +
    stats.projectFiles.skipped
  )
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const rounded = value >= 10 ? Math.round(value).toString() : value.toFixed(1)
  return `${rounded} ${units[unit]}`
}
