import { canonicalExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import {
  UNKNOWN_HOST_GROUP_ID,
  botHostGroupCollapseKey,
  hostGroupTone,
  type HostGroupTone
} from '../sidebar-list/hosts/host-group-tone'

export type BotHostGroupId = ExecutionHostId | typeof UNKNOWN_HOST_GROUP_ID

export type BotHostCardPosition = 'start' | 'middle' | 'end' | 'single'

export type BotHostEntryBase = {
  id: string
  kind: 'bot' | 'group'
  bot?: { hostId?: string | null }
  group?: { hostId?: string | null }
}

export type BotHostFolderRow<E extends BotHostEntryBase> = {
  kind: 'folder'
  id: string
  folder: { id: string; folded: boolean }
  members: readonly E[]
}

export type BotHostRow<E extends BotHostEntryBase> = E | BotHostFolderRow<E>

export type BotHostHeaderRow = {
  kind: 'host-header'
  id: string
  hostGroupId: BotHostGroupId
  hostId: ExecutionHostId | null
  tone: HostGroupTone
  count: number
  collapsed: boolean
  mixedHosts: boolean
  cardPosition: 'start' | 'single'
}

export type BotHostEntryRow<E extends BotHostEntryBase> = {
  kind: 'host-entry'
  id: string
  entry: BotHostRow<E>
  /** Position in the source rows, so drag indexes stay aligned with the ungrouped list. */
  sourceIndex: number
  hostGroupId: BotHostGroupId
  tone: HostGroupTone
  cardPosition: BotHostCardPosition
  mixedHosts: boolean
}

export type BotHostDisplayRow<E extends BotHostEntryBase> = BotHostHeaderRow | BotHostEntryRow<E>

function entryHostGroupId(entry: BotHostEntryBase): BotHostGroupId {
  const raw = entry.kind === 'bot' ? entry.bot?.hostId : entry.group?.hostId
  return canonicalExecutionHostId(raw) ?? UNKNOWN_HOST_GROUP_ID
}

/** Known host ids in first-appearance order, for host tabs. Unknown and invalid ids stay out. */
export function botHostGroupIdsFromEntries(
  entries: readonly BotHostEntryBase[]
): ExecutionHostId[] {
  const seen = new Set<ExecutionHostId>()
  const ids: ExecutionHostId[] = []
  for (const entry of entries) {
    const hostId = canonicalExecutionHostId(
      entry.kind === 'bot' ? entry.bot?.hostId : entry.group?.hostId
    )
    if (hostId && !seen.has(hostId)) {
      seen.add(hostId)
      ids.push(hostId)
    }
  }
  return ids
}

type Unit<E extends BotHostEntryBase> = {
  primary: BotHostGroupId
  count: number
  mixedHosts: boolean
  entries: { row: BotHostRow<E>; sourceIndex: number; mixedHosts: boolean }[]
}

function isFolderRow<E extends BotHostEntryBase>(row: BotHostRow<E>): row is BotHostFolderRow<E> {
  return row.kind === 'folder'
}

function unitFromFolder<E extends BotHostEntryBase>(
  rows: readonly BotHostRow<E>[],
  index: number,
  row: BotHostFolderRow<E>,
  selectedHostId: ExecutionHostId | null
): { unit: Unit<E>; nextIndex: number } {
  const memberIds = new Set(row.members.map((member) => member.id))
  const matchingMembers = selectedHostId
    ? row.members.filter((member) => entryHostGroupId(member) === selectedHostId)
    : row.members
  const memberGroups: BotHostGroupId[] = []
  for (const member of row.members) {
    const groupId = entryHostGroupId(member)
    if (!memberGroups.includes(groupId)) {
      memberGroups.push(groupId)
    }
  }
  const primary: BotHostGroupId = selectedHostId ?? memberGroups[0] ?? UNKNOWN_HOST_GROUP_ID
  const mixedHosts = !selectedHostId && memberGroups.length > 1
  const displayRow: BotHostFolderRow<E> =
    matchingMembers === row.members ? row : { ...row, members: matchingMembers }
  const entries: Unit<E>['entries'] = [{ row: displayRow, sourceIndex: index, mixedHosts }]
  let nextIndex = index + 1
  if (!row.folder.folded) {
    while (nextIndex < rows.length) {
      const next = rows[nextIndex]!
      if (isFolderRow(next) || !memberIds.has(next.id)) {
        break
      }
      const groupId = entryHostGroupId(next)
      if (!selectedHostId || groupId === selectedHostId) {
        entries.push({ row: next, sourceIndex: nextIndex, mixedHosts: false })
      }
      nextIndex++
    }
  }
  return {
    unit: { primary, count: matchingMembers.length, mixedHosts, entries },
    nextIndex
  }
}

/**
 * Groups the Bots list rows by the host each row belongs to. A folder travels with all its visible
 * members; when members span hosts it stays with the first member's host and is marked mixed.
 */
export function buildBotHostDisplayRows<E extends BotHostEntryBase>(
  rows: readonly BotHostRow<E>[],
  options: {
    collapsedKeys: ReadonlySet<string>
    /** Strict host filter for tab selection; shared hosts bypass the store filter, so re-check here. */
    selectedHostId?: ExecutionHostId | null
  }
): BotHostDisplayRow<E>[] {
  const selectedHostId = options.selectedHostId ?? null
  const groups = new Map<BotHostGroupId, { units: Unit<E>[]; count: number; mixedHosts: boolean }>()
  const append = (unit: Unit<E>): void => {
    const current = groups.get(unit.primary)
    if (current) {
      current.units.push(unit)
      current.count += unit.count
      current.mixedHosts ||= unit.mixedHosts
    } else {
      groups.set(unit.primary, {
        units: [unit],
        count: unit.count,
        mixedHosts: unit.mixedHosts
      })
    }
  }
  for (let index = 0; index < rows.length;) {
    const row = rows[index]!
    if (isFolderRow(row)) {
      const { unit, nextIndex } = unitFromFolder(rows, index, row, selectedHostId)
      if (!selectedHostId || unit.count > 0) {
        append(unit)
      }
      index = nextIndex
      continue
    }
    const primary = entryHostGroupId(row)
    if (!selectedHostId || primary === selectedHostId) {
      append({
        primary,
        count: 1,
        mixedHosts: false,
        entries: [{ row, sourceIndex: index, mixedHosts: false }]
      })
    }
    index++
  }
  const orderedGroups = [...groups.entries()].sort(([left], [right]) => {
    if (left === right) {
      return 0
    }
    if (left === UNKNOWN_HOST_GROUP_ID) {
      return 1
    }
    if (right === UNKNOWN_HOST_GROUP_ID) {
      return -1
    }
    return 0
  })
  const displayRows: BotHostDisplayRow<E>[] = []
  for (const [hostGroupId, group] of orderedGroups) {
    const collapsed = options.collapsedKeys.has(botHostGroupCollapseKey(hostGroupId))
    const tone = hostGroupTone(hostGroupId)
    displayRows.push({
      kind: 'host-header',
      id: `host-header:${hostGroupId}`,
      hostGroupId,
      hostId: hostGroupId === UNKNOWN_HOST_GROUP_ID ? null : hostGroupId,
      tone,
      count: group.count,
      collapsed,
      mixedHosts: group.mixedHosts,
      cardPosition: collapsed ? 'single' : 'start'
    })
    if (collapsed) {
      continue
    }
    const entries = group.units.flatMap((unit) => unit.entries)
    entries.forEach(({ row, sourceIndex, mixedHosts }, index) => {
      displayRows.push({
        kind: 'host-entry',
        id: row.id,
        entry: row,
        sourceIndex,
        hostGroupId,
        tone,
        cardPosition: index === entries.length - 1 ? 'end' : 'middle',
        mixedHosts
      })
    })
  }
  return displayRows
}
