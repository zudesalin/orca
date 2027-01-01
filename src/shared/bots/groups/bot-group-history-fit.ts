import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'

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

/** A line cut shorter than this says too little to keep. */
const SHORTENED_LINE_MIN = 200

/** Room history lines serialized under the context budget, newest first: the first line past it loses
 *  its middle and the ones before go. Never the last `kept` (lines a turn must see, such as the reply
 *  that handed it the turn). */
export function fitBotGroupContext(lines: readonly unknown[], kept = 0): string {
  const whole = JSON.stringify(lines)
  if (whole.length <= BOT_GROUP_CONTEXT_MAX) {
    return whole
  }
  const tail: string[] = []
  // Count the opening bracket, then each line and its comma or closing bracket.
  let room = BOT_GROUP_CONTEXT_MAX - 1
  let index = lines.length - 1
  for (; index >= 0; index--) {
    const encoded = JSON.stringify(lines[index]) ?? 'null'
    if (encoded.length >= room && index < lines.length - kept) {
      break
    }
    tail.push(encoded)
    room -= encoded.length + 1
  }
  const shortened = index >= 0 ? shortenedLine(lines[index], room - 1) : null
  if (shortened) {
    tail.push(shortened)
  }
  return `[${tail.toReversed().join(',')}]`
}

/** `line` serialized within `room`, its text's start and end around an ellipsis; null when little fits. */
function shortenedLine(line: unknown, room: number): string | null {
  if (typeof line !== 'object' || !line || !('text' in line) || typeof line.text !== 'string') {
    return null
  }
  const { text } = line
  const cut = (length: number): string =>
    JSON.stringify({
      ...line,
      text: `${sliceAtCodeUnitLimit(text, Math.floor(length / 2))}…${sliceTailAtCodeUnitLimit(text, Math.floor(length / 2))}`
    })
  // Color codes and quotes take several characters each when encoded, so look for the longest cut that fits.
  let fits = 0
  let tooLong = Math.min(text.length, room) + 1
  while (tooLong - fits > 1) {
    const length = Math.floor((fits + tooLong) / 2)
    if (cut(length).length <= room) {
      fits = length
    } else {
      tooLong = length
    }
  }
  return fits < SHORTENED_LINE_MIN ? null : cut(fits)
}
