import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId
} from '../../execution-host/execution-host'

export const HOST_GROUP_TONES = [
  'blue',
  'green',
  'violet',
  'amber',
  'rose',
  'teal',
  'slate'
] as const
export type HostGroupTone = (typeof HOST_GROUP_TONES)[number]

/** Group id for bots whose host id is missing or invalid, or projects without host metadata. */
export const UNKNOWN_HOST_GROUP_ID = 'unknown'
export const HOST_GROUP_UNKNOWN_TONE: HostGroupTone = 'slate'

const LOCAL_TONE: HostGroupTone = 'blue'
// Blue stays this computer's color, slate stays the unknown-host color.
const REMOTE_TONES: readonly HostGroupTone[] = ['green', 'violet', 'amber', 'rose', 'teal']

function hashHostId(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Stable tint for a host across reloads and themes: same canonical host id always picks the same tone. */
export function hostGroupTone(hostId: string | null | undefined): HostGroupTone {
  if (!hostId || hostId === UNKNOWN_HOST_GROUP_ID) {
    return HOST_GROUP_UNKNOWN_TONE
  }
  const canonical = canonicalExecutionHostId(hostId)
  if (!canonical) {
    return HOST_GROUP_UNKNOWN_TONE
  }
  if (canonical === LOCAL_EXECUTION_HOST_ID) {
    return LOCAL_TONE
  }
  return REMOTE_TONES[hashHostId(canonical) % REMOTE_TONES.length]!
}

/** Persisted collapse key for a Bots host section, kept apart from project `host:<id>` keys. */
export function botHostGroupCollapseKey(groupId: string): string {
  return `bot-host:${groupId}`
}
