import type { BotSyncRow } from '../../shared/computer-sync/bot-sync-protocol'

/** Source row to wire row: every SQLite column a journal/chat row holds, with blobs base64-wrapped. */
export function toBotSyncRow(row: Record<string, unknown>): BotSyncRow | null {
  const out: BotSyncRow = {}
  for (const [key, value] of Object.entries(row)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value
    } else if (value === null) {
      out[key] = null
    } else if (typeof value === 'bigint') {
      out[key] = Number(value)
    } else if (value instanceof Uint8Array) {
      out[key] = { b64: Buffer.from(value).toString('base64') }
    } else if (value !== undefined) {
      return null
    }
  }
  return out
}

export function fromBotSyncValue(value: unknown): unknown {
  if (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    typeof (value as { b64?: unknown }).b64 === 'string'
  ) {
    return Buffer.from((value as { b64: string }).b64, 'base64')
  }
  return value
}
