import type { BotSyncStats } from '../../shared/computer-sync/bot-sync-protocol'
import { BOT_SYNC_MAX_CONFLICTS } from '../../shared/computer-sync/bot-sync-protocol'

export type Stats = BotSyncStats

export function addConflict(conflicts: string[], message: string): void {
  if (conflicts.length < BOT_SYNC_MAX_CONFLICTS) {
    conflicts.push(message.slice(0, 300))
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseRecord(recordJson: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(recordJson)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}
