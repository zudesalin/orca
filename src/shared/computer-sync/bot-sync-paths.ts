import { BOT_HOME_MEMORY_DIR, BOT_HOME_TOP_LEVEL_FILES } from './computer-sync-scope'

const BOT_SYNC_HOME_SEGMENT = /^[A-Za-z0-9._-]+$/u
const BOT_SYNC_HOME_MAX_DEPTH = 8

/** Home files carried by single-bot sync: SOUL.md, MEMORY.md, and any file under memory/ (bytes). */
export function isBotSyncHomePath(relativePath: string): boolean {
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
  if (segments.some((segment) => !BOT_SYNC_HOME_SEGMENT.test(segment))) {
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
  return segments.length >= 2 && segments.length <= BOT_SYNC_HOME_MAX_DEPTH + 1
}
