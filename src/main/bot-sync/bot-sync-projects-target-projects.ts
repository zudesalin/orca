import { createHash } from 'node:crypto'
import type { BotSyncProjectEntry } from '../../shared/computer-sync/bot-sync-protocol'
import type { Project, ProjectCreateArgs, ProjectMember } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import { BotSyncError } from './bot-sync-error'
import {
  comparePath,
  projectIdForRepo,
  type BotSyncTargetProjectDeps
} from './bot-sync-projects-target-helpers'

export type TargetProjectEntry = { entry: BotSyncProjectEntry; repo: Repo }

function aggregateProjectIdBase(sourceProjectId: string): string {
  return `proj_botsync_${createHash('sha256').update(sourceProjectId).digest('hex').slice(0, 16)}`
}

export function allocateAggregateProjectId(
  sourceProjectId: string,
  projects: readonly Project[]
): string {
  const used = new Set(projects.map((project) => project.id))
  const base = aggregateProjectIdBase(sourceProjectId)
  if (!used.has(base)) {
    return base
  }
  let suffix = 2
  while (used.has(`${base}-${suffix}`)) {
    suffix += 1
  }
  return `${base}-${suffix}`
}

function findProjectCoveringRepos(
  projects: readonly Project[],
  repoIds: readonly string[]
): Project | undefined {
  if (repoIds.length === 0) {
    return undefined
  }
  const required = new Set(repoIds)
  const covering = projects.filter((project) => {
    const owned = new Set(project.sourceRepoIds ?? [])
    return [...required].every((repoId) => owned.has(repoId))
  })
  covering.sort(
    (left, right) => Number(Boolean(right.isStandalone)) - Number(Boolean(left.isStandalone))
  )
  return covering[0]
}

export function uniqueTargetEntries(entries: readonly TargetProjectEntry[]): TargetProjectEntry[] {
  const seen = new Set<string>()
  const unique: TargetProjectEntry[] = []
  for (const item of entries) {
    if (seen.has(item.repo.id)) {
      continue
    }
    seen.add(item.repo.id)
    unique.push(item)
  }
  return unique
}

function buildTargetMember(item: TargetProjectEntry, usedIds: Set<string>): ProjectMember {
  const repo = item.repo
  const baseId = `member_${repo.id}`
  let memberId = baseId
  let suffix = 2
  while (usedIds.has(memberId)) {
    memberId = `${baseId}_${suffix}`
    suffix += 1
  }
  usedIds.add(memberId)
  const displayName =
    (item.entry.name || repo.displayName || item.entry.sourceId).trim().slice(0, 200) || repo.id
  const kind = repo.kind ?? item.entry.repoKind ?? 'folder'
  return {
    id: memberId,
    displayName,
    kind,
    repoId: repo.id,
    sourcePath: repo.path
  }
}

function buildTargetMembers(group: readonly TargetProjectEntry[]): ProjectMember[] {
  const usedIds = new Set<string>()
  return group.map((item) => buildTargetMember(item, usedIds))
}

function missingTargetMembers(
  project: Project,
  group: readonly TargetProjectEntry[]
): ProjectMember[] | null {
  const members = [...(project.members ?? [])]
  const seenRepoIds = new Set<string>()
  const seenPaths = new Set<string>()
  const usedIds = new Set<string>()
  for (const member of members) {
    if (member.id) {
      usedIds.add(member.id)
    }
    if (member.repoId) {
      seenRepoIds.add(member.repoId)
    }
    if (member.sourcePath) {
      seenPaths.add(comparePath(member.sourcePath))
    }
  }
  let changed = false
  for (const item of group) {
    const pathKey = comparePath(item.repo.path)
    if (seenRepoIds.has(item.repo.id) || seenPaths.has(pathKey)) {
      continue
    }
    members.push(buildTargetMember(item, usedIds))
    seenRepoIds.add(item.repo.id)
    seenPaths.add(pathKey)
    changed = true
  }
  return changed ? members : null
}

function createTargetAggregateProject(
  store: BotSyncTargetProjectDeps['store'],
  projectId: string,
  group: readonly TargetProjectEntry[]
): Project {
  const api = store?.parts?.projects
  if (!api?.createProject) {
    throw new BotSyncError('target_store_unavailable', 'This computer cannot store projects.')
  }
  const first = group[0]!
  const displayName =
    (first.entry.sourceProjectName || first.entry.name || 'Project').trim().slice(0, 200) ||
    'Project'
  const badgeColor = first.entry.sourceProjectBadgeColor || first.repo.badgeColor || '#64748b'
  const iconEntry = group.find((item) => item.entry.sourceProjectRepoIcon !== undefined)
  const args: ProjectCreateArgs = {
    id: projectId,
    displayName,
    badgeColor,
    ...(iconEntry?.entry.sourceProjectRepoIcon !== undefined
      ? {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the icon was credential-stripped at the source and is stored opaquely as the project appearance value.
          repoIcon: iconEntry.entry.sourceProjectRepoIcon as Project['repoIcon']
        }
      : {}),
    members: buildTargetMembers(group)
  }
  return api.createProject(args)
}

function updateTargetProjectMembers(
  store: BotSyncTargetProjectDeps['store'],
  projectId: string,
  members: readonly ProjectMember[]
): void {
  const api = store?.parts?.projects
  if (api?.updateProject) {
    api.updateProject(projectId, { members: [...members] })
    return
  }
  store?.updateProject?.(projectId, { members: [...members] })
}

export function resolveTargetProjectMapping(args: {
  store: BotSyncTargetProjectDeps['store']
  sourceProjectId: string
  rawGroup: readonly TargetProjectEntry[]
  dryRun: boolean
}): { sourceProjectId: string; targetProjectId: string } | null {
  const group = uniqueTargetEntries(args.rawGroup)
  const first = group[0]
  if (!first) {
    return null
  }
  const multiRepo =
    group.length > 1 || group.some((item) => item.entry.sourceProjectMultiRepo === true)
  if (!multiRepo) {
    const targetProjectId = args.store
      ? projectIdForRepo(args.store, first.repo)
      : `repo:${first.repo.id}`
    return { sourceProjectId: args.sourceProjectId, targetProjectId }
  }
  const existingProjects = args.store?.getProjects?.() ?? []
  const repoIds = group.map((item) => item.repo.id)
  const covering = findProjectCoveringRepos(existingProjects, repoIds)
  if (covering) {
    if (!args.dryRun) {
      const members = missingTargetMembers(covering, group)
      if (members) {
        updateTargetProjectMembers(args.store, covering.id, members)
      }
    }
    return { sourceProjectId: args.sourceProjectId, targetProjectId: covering.id }
  }
  let targetProjectId = allocateAggregateProjectId(args.sourceProjectId, existingProjects)
  if (!args.dryRun) {
    targetProjectId = createTargetAggregateProject(args.store, targetProjectId, group).id
  }
  return { sourceProjectId: args.sourceProjectId, targetProjectId }
}
