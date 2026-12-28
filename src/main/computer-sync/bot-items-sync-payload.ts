import type SyncDatabase from '../sqlite/sync-database'
import {
  BOT_ITEM_LINK_KINDS,
  BOT_ITEM_STATUSES,
  type BotItemLinkKind,
  type BotItemStatus
} from '../../shared/bots/items/bot-items'
import { canonicalJson, sha256Hex } from './sync-record'

type SyncedItemEvent = {
  fingerprint: string
  kind: string
  actor: unknown
  data: unknown
  createdAt: number
}

type SyncedItemLink = {
  kind: BotItemLinkKind
  ref: string
}

export type SyncedItemPayload = {
  uid: string
  number: number
  ownerBotId: string
  chatId: string
  source: unknown
  madeBy: unknown
  title: string
  description: string | null
  doneMeans: string | null
  status: BotItemStatus
  closeNote: string | null
  snoozedUntil: number | null
  assigneeKind: 'owner' | null
  actsForAccounts: unknown
  questionEventFingerprint: string | null
  waitEventFingerprint: string | null
  reassignEventFingerprint: string | null
  createdAt: number
  updatedAt: number
  closedAt: number | null
  lastActivityAt: number
  events: SyncedItemEvent[]
  links: SyncedItemLink[]
}

export type RawRow = Record<string, unknown>

export function parseJsonColumn(value: unknown): unknown {
  if (typeof value !== 'string' || value.length === 0) {
    return null
  }
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

export function textOf(value: unknown): string {
  return typeof value === 'string' ? value : String(value ?? '')
}

export function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function numberOf(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint') {
    return Number(value)
  }
  return fallback
}

export function optionalNumberOf(value: unknown): number | null {
  if (typeof value === 'number') {
    return value
  }
  if (typeof value === 'bigint') {
    return Number(value)
  }
  return null
}

export function actorKindOf(actor: unknown): string | null {
  if (typeof actor !== 'object' || actor === null) {
    return null
  }
  const kind = (actor as { kind?: unknown }).kind
  return typeof kind === 'string' ? kind : null
}

export function eventFingerprint(event: {
  kind: string
  actor: unknown
  data: unknown
  createdAt: number
}): string {
  return sha256Hex(
    canonicalJson({
      kind: event.kind,
      actor: event.actor ?? null,
      data: event.data ?? {},
      createdAt: event.createdAt
    })
  )
}

function parseEvents(value: unknown): SyncedItemEvent[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const events: SyncedItemEvent[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      return null
    }
    const source = entry as Record<string, unknown>
    if (typeof source.fingerprint !== 'string' || typeof source.kind !== 'string') {
      return null
    }
    if (typeof source.createdAt !== 'number') {
      return null
    }
    events.push({
      fingerprint: source.fingerprint,
      kind: source.kind,
      actor: source.actor ?? null,
      data: source.data ?? {},
      createdAt: source.createdAt
    })
  }
  return events
}

function parseLinks(value: unknown): SyncedItemLink[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const links: SyncedItemLink[] = []
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) {
      return null
    }
    const source = entry as Record<string, unknown>
    if (typeof source.kind !== 'string' || typeof source.ref !== 'string') {
      return null
    }
    if (!(BOT_ITEM_LINK_KINDS as readonly string[]).includes(source.kind)) {
      continue
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: kind is checked against BOT_ITEM_LINK_KINDS above.
    links.push({ kind: source.kind as BotItemLinkKind, ref: source.ref })
  }
  return links
}

export function parseItemPayload(value: unknown): SyncedItemPayload | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const source = value as Record<string, unknown>
  if (
    typeof source.uid !== 'string' ||
    typeof source.number !== 'number' ||
    typeof source.ownerBotId !== 'string' ||
    typeof source.chatId !== 'string' ||
    typeof source.title !== 'string' ||
    typeof source.status !== 'string'
  ) {
    return null
  }
  if (!(BOT_ITEM_STATUSES as readonly string[]).includes(source.status)) {
    return null
  }
  const events = parseEvents(source.events)
  const links = parseLinks(source.links)
  if (!events || !links) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status is checked against BOT_ITEM_STATUSES above.
  const status = source.status as BotItemStatus
  return {
    uid: source.uid,
    number: source.number,
    ownerBotId: source.ownerBotId,
    chatId: source.chatId,
    source: source.source ?? null,
    madeBy: source.madeBy ?? null,
    title: source.title,
    description: optionalText(source.description),
    doneMeans: optionalText(source.doneMeans),
    status,
    closeNote: optionalText(source.closeNote),
    snoozedUntil: optionalNumberOf(source.snoozedUntil),
    assigneeKind: source.assigneeKind === 'owner' ? 'owner' : null,
    actsForAccounts: source.actsForAccounts ?? null,
    questionEventFingerprint:
      typeof source.questionEventFingerprint === 'string' ? source.questionEventFingerprint : null,
    waitEventFingerprint:
      typeof source.waitEventFingerprint === 'string' ? source.waitEventFingerprint : null,
    reassignEventFingerprint:
      typeof source.reassignEventFingerprint === 'string' ? source.reassignEventFingerprint : null,
    createdAt: typeof source.createdAt === 'number' ? source.createdAt : 0,
    updatedAt: typeof source.updatedAt === 'number' ? source.updatedAt : 0,
    closedAt: optionalNumberOf(source.closedAt),
    lastActivityAt: typeof source.lastActivityAt === 'number' ? source.lastActivityAt : 0,
    events,
    links
  }
}

export function readItemPayload(db: SyncDatabase, row: RawRow): SyncedItemPayload {
  const uid = textOf(row.uid)
  const eventRows = db
    .prepare(
      'SELECT id, kind, actor, data, created_at FROM item_events WHERE item_uid = ? ORDER BY id'
    )
    .all(uid)
  const events: SyncedItemEvent[] = []
  const fingerprintById = new Map<number, string>()
  for (const eventRow of eventRows) {
    const event: SyncedItemEvent = {
      fingerprint: '',
      kind: textOf(eventRow.kind),
      actor: parseJsonColumn(eventRow.actor),
      data: parseJsonColumn(eventRow.data) ?? {},
      createdAt: numberOf(eventRow.created_at)
    }
    event.fingerprint = eventFingerprint(event)
    fingerprintById.set(numberOf(eventRow.id), event.fingerprint)
    events.push(event)
  }
  events.sort(
    (left, right) =>
      left.createdAt - right.createdAt ||
      (left.fingerprint < right.fingerprint ? -1 : left.fingerprint > right.fingerprint ? 1 : 0)
  )
  const links: SyncedItemLink[] = db
    .prepare('SELECT kind, ref FROM item_links WHERE item_uid = ? ORDER BY kind, ref')
    .all(uid)
    .flatMap((linkRow) => {
      const kind = textOf(linkRow.kind)
      if (!(BOT_ITEM_LINK_KINDS as readonly string[]).includes(kind)) {
        return []
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: kind is checked against BOT_ITEM_LINK_KINDS above.
      return [{ kind: kind as BotItemLinkKind, ref: textOf(linkRow.ref) }]
    })
  const questionEvent = optionalNumberOf(row.question_event)
  const waitEvent = optionalNumberOf(row.wait_event)
  const reassignEvent = optionalNumberOf(row.reassign_event)
  return {
    uid,
    number: numberOf(row.number),
    ownerBotId: textOf(row.owner_bot_id),
    chatId: textOf(row.chat_id),
    source: parseJsonColumn(row.source),
    madeBy: parseJsonColumn(row.made_by),
    title: textOf(row.title),
    description: optionalText(row.description),
    doneMeans: optionalText(row.done_means),
    status: (BOT_ITEM_STATUSES as readonly string[]).includes(textOf(row.status))
      ? (textOf(row.status) as BotItemStatus)
      : 'planned',
    closeNote: optionalText(row.close_note),
    snoozedUntil: optionalNumberOf(row.snoozed_until),
    assigneeKind: row.assignee_kind === 'owner' ? 'owner' : null,
    actsForAccounts: parseJsonColumn(row.acts_for_accounts),
    questionEventFingerprint:
      questionEvent === null ? null : (fingerprintById.get(questionEvent) ?? null),
    waitEventFingerprint: waitEvent === null ? null : (fingerprintById.get(waitEvent) ?? null),
    reassignEventFingerprint:
      reassignEvent === null ? null : (fingerprintById.get(reassignEvent) ?? null),
    createdAt: numberOf(row.created_at),
    updatedAt: numberOf(row.updated_at),
    closedAt: optionalNumberOf(row.closed_at),
    lastActivityAt: numberOf(row.last_activity_at),
    events,
    links
  }
}
