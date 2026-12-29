import { createHash } from 'node:crypto'
import { basename, join, parse, resolve } from 'node:path'
import type { Repo } from '../../shared/repository/repo-types'

export type ProjectMemberCandidate = {
  path: string
  repoId?: string
  displayName?: string
  relativePath?: string
  repo?: Repo
}

export type PlannedProjectMember = {
  candidate: ProjectMemberCandidate
  repo: Repo | undefined
  sourceId: string
  name: string
  relativePath: string
  relativeDir: string
}

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 48)
  return slug.length > 0 ? slug : 'item'
}

export function shortId(id: string): string {
  const clean = id.toLowerCase().replace(/[^a-z0-9]/gu, '')
  if (clean.length > 0) {
    return clean.slice(0, 8)
  }
  return createHash('sha256').update(id).digest('hex').slice(0, 8)
}

export function normalizePath(path: string): string {
  return resolve(path)
}

export function comparePath(path: string): string {
  return normalizePath(path).replaceAll('\\', '/').replace(/\/+$/u, '').toLowerCase()
}

export function allocateRelativeDir(
  prefix: string,
  name: string,
  id: string,
  used: Set<string>
): string {
  const base = `${prefix}/${slugify(name)}-${shortId(id)}`
  let candidate = base
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

function allocateUniqueRelativePath(base: string, used: Set<string>): string {
  const lower = base.toLowerCase()
  if (!used.has(lower)) {
    used.add(lower)
    return base
  }
  let suffix = 2
  while (used.has(`${lower}-${suffix}`)) {
    suffix += 1
  }
  const unique = `${base}-${suffix}`
  used.add(unique.toLowerCase())
  return unique
}

function splitNativePath(path: string): { root: string; segments: string[] } {
  const parsed = parse(path)
  const root = parsed.root
  const rest = path.slice(root.length)
  const segments = rest.split(/[\\/]+/u).filter(Boolean)
  return { root, segments }
}

function relativeInside(ancestor: string, candidate: string): string | null {
  const base = splitNativePath(resolve(ancestor))
  const target = splitNativePath(resolve(candidate))
  if (!base.root || base.root.toLowerCase() !== target.root.toLowerCase()) {
    return null
  }
  if (target.segments.length < base.segments.length) {
    return null
  }
  for (let index = 0; index < base.segments.length; index += 1) {
    if (base.segments[index]!.toLowerCase() !== target.segments[index]!.toLowerCase()) {
      return null
    }
  }
  return target.segments.slice(base.segments.length).join('/')
}

function computeCommonAnchor(paths: readonly string[]): string | null {
  if (paths.length < 2) {
    return null
  }
  const split = paths.map((path) => splitNativePath(resolve(path)))
  const first = split[0]!
  if (!first.root) {
    return null
  }
  const rootKey = first.root.toLowerCase()
  for (const entry of split) {
    if (entry.root.toLowerCase() !== rootKey) {
      return null
    }
  }
  let commonLen = first.segments.length
  for (const entry of split.slice(1)) {
    commonLen = Math.min(commonLen, entry.segments.length)
    for (let index = 0; index < commonLen; index += 1) {
      if (entry.segments[index]!.toLowerCase() !== first.segments[index]!.toLowerCase()) {
        commonLen = index
        break
      }
    }
  }
  if (commonLen === 0) {
    return null
  }
  return join(first.root, ...first.segments.slice(0, commonLen))
}

function normalizeSafeRelative(raw: string | undefined): string | null {
  if (!raw) {
    return null
  }
  const normalized = raw
    .trim()
    .replaceAll('\\', '/')
    .replace(/^(\.\/)+/u, '')
    .replace(/\/+$/u, '')
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/u.test(normalized)) {
    return null
  }
  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null
  }
  return segments.join('/')
}

function sanitizeRelativeSegment(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/]+/gu, '-')
    .replace(/[^a-zA-Z0-9._-]/gu, '-')
    .replace(/^\.+/u, '')
    .replace(/-+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return cleaned || 'member'
}

export function planMemberRelativePaths(candidates: readonly ProjectMemberCandidate[]): string[] {
  const paths = candidates.map((candidate) => candidate.path)
  let rootIndex = -1
  for (let index = 0; index < paths.length; index += 1) {
    const anchor = paths[index]!
    if (
      paths.every(
        (candidatePath, otherIndex) =>
          otherIndex === index || relativeInside(anchor, candidatePath) !== null
      )
    ) {
      rootIndex = index
      break
    }
  }
  const anchorPath = rootIndex >= 0 ? paths[rootIndex]! : computeCommonAnchor(paths)
  const used = new Set<string>([''])
  return candidates.map((candidate, index) => {
    const explicit = normalizeSafeRelative(candidate.relativePath)
    if (explicit) {
      return allocateUniqueRelativePath(explicit, used)
    }
    if (index === rootIndex) {
      return ''
    }
    const derived = anchorPath ? relativeInside(anchorPath, candidate.path) : null
    if (derived && derived.length > 0) {
      const safe = normalizeSafeRelative(derived)
      if (safe) {
        return allocateUniqueRelativePath(safe, used)
      }
    }
    const fallback = sanitizeRelativeSegment(
      candidate.displayName?.trim() || basename(candidate.path) || candidate.repoId || 'member'
    )
    return allocateUniqueRelativePath(fallback, used)
  })
}
