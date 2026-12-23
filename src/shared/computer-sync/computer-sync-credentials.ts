/** Auth material never travels. Host/path stay, `user:password@` and query secrets go. */
export function stripCredentialsFromUrl(raw: string): string {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'ssh:') {
      return raw
    }
    if (url.username || url.password) {
      url.username = ''
      url.password = ''
    }
    for (const name of Array.from(url.searchParams.keys())) {
      if (/token|secret|password|key|auth/iu.test(name)) {
        url.searchParams.delete(name)
      }
    }
    return url.toString()
  } catch {
    // scp-like git remote user@host:path - drop the userinfo before the @.
    return raw.replace(/^[^/@\s]+@(?=[^/\s]+:)/u, '')
  }
}

export function stripCredentialsDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return /^(?:https?|ssh):\/\//iu.test(value) ? stripCredentialsFromUrl(value) : value
  }
  if (Array.isArray(value)) {
    return value.map(stripCredentialsDeep)
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value)) {
      out[key] = stripCredentialsDeep(entry)
    }
    return out
  }
  return value
}
