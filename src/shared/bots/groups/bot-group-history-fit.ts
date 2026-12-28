import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

/** The serialized room history a member turn quotes, at most. */
export const BOT_GROUP_CONTEXT_MAX = 24_000

function shrinkPrefix<T extends { text: string }>(
  record: T,
  length: number
): T & { text: string; truncated: true } {
  const text = length === 0 ? '…' : `${sliceAtCodeUnitLimit(record.text, length)}…`
  return { ...record, text, truncated: true }
}

/** The longest cut of `record.text` whose serialized line fits `limit`, keeping metadata intact. */
export function shrinkRoomText<T extends { text: string }>(
  record: T,
  limit: number
): (T & { truncated: true }) | null {
  if (limit <= 0) {
    return null
  }
  if (record.text.length > 0 && JSON.stringify(shrinkPrefix(record, 0)).length <= limit) {
    let low = 0
    let high = record.text.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (JSON.stringify(shrinkPrefix(record, mid)).length <= limit) {
        low = mid
      } else {
        high = mid - 1
      }
    }
    return shrinkPrefix(record, low)
  }
  const empty = { ...record, text: '', truncated: true as const }
  return JSON.stringify(empty).length <= limit ? empty : null
}

function fitLineEncoded(line: unknown, limit: number): string | null {
  if (!line || typeof line !== 'object' || Array.isArray(line)) {
    return null
  }
  const record = line as { text?: unknown }
  if (typeof record.text !== 'string') {
    return null
  }
  const shrunk = shrinkRoomText(record as { text: string }, limit)
  return shrunk ? JSON.stringify(shrunk) : null
}

/** Room history lines serialized under the context budget: the oldest go first, never the last
 *  `kept` (lines a turn must see, such as the reply that handed it the turn). A newest line that
 *  alone exceeds the budget keeps its start and marks itself truncated. */
export function fitBotGroupContext(lines: readonly unknown[], kept = 0): string {
  const context = JSON.stringify(lines)
  if (context.length <= BOT_GROUP_CONTEXT_MAX) {
    return context
  }
  const requiredFrom = lines.length - Math.min(Math.max(kept, 0), lines.length)
  const selected: string[] = []
  let used = 2
  for (let index = lines.length - 1; index >= 0; index--) {
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    const comma = selected.length > 0 ? 1 : 0
    if (used + comma + encoded.length <= BOT_GROUP_CONTEXT_MAX) {
      selected.push(encoded)
      used += comma + encoded.length
      continue
    }
    const required = index === lines.length - 1 || index >= requiredFrom
    if (!required) {
      break
    }
    const shrunk = fitLineEncoded(lines[index], BOT_GROUP_CONTEXT_MAX - used - comma)
    if (shrunk === null) {
      break
    }
    selected.push(shrunk)
    used += comma + shrunk.length
  }
  return `[${selected.toReversed().join(',')}]`
}
