import { stripCredentialsDeep } from './computer-sync-credentials'

/** Credential-shaped config keys never travel to another computer; the target keeps its own. */
const SECRET_KEY =
  /(?:password|passwd|passphrase|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|credential|authorization|cookie|signing[-_]?key)/iu

/** Drops credential keys at any depth and scrubs credentials embedded in URL-shaped strings. */
export function stripBotSyncSecretsDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripBotSyncSecretsDeep)
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (SECRET_KEY.test(key)) {
        continue
      }
      out[key] = stripBotSyncSecretsDeep(entry)
    }
    return out
  }
  return stripCredentialsDeep(value)
}
