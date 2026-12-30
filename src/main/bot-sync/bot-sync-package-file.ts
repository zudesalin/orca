import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { Readable } from 'node:stream'
import {
  BOT_SYNC_PACKAGE_CHUNK_BYTES,
  BOT_SYNC_PACKAGE_FORMAT_VERSION,
  BOT_SYNC_PACKAGE_MAX_BYTES,
  type BotSyncRow,
  type BotSyncScopes,
  type BotSyncSession
} from '../../shared/computer-sync/bot-sync-protocol'
import { isBotSyncHomePath } from '../../shared/computer-sync/bot-sync-paths'
import { BotSyncError } from './bot-sync-error'
import { isRecord } from './bot-sync-target-shared'

const MAGIC = Buffer.from('ORCASYNC', 'ascii')
const HEADER_BYTES = MAGIC.length + 4 + 8
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024
export const BOT_SYNC_PACKAGE_MAX_ENTRY_BYTES = 512 * 1024 * 1024
const MAX_ENTRY_BYTES = BOT_SYNC_PACKAGE_MAX_ENTRY_BYTES
const SKIPPED_CATEGORIES = new Set(['sessions', 'messages', 'files', 'items'])

export type BotSyncSkippedCategory = 'sessions' | 'messages' | 'files' | 'items'

export type BotSyncSkippedEntry = {
  category: BotSyncSkippedCategory
  count: number
  ref: string
  reason: string
}

export type BotSyncPayloadFile = { relativePath: string; data: Buffer }

/** Everything one local bot contributes to a single sync, carried inside one package file. */
export type BotSyncPayload = {
  source: { botId: string; botName: string }
  target: { botId: string; createIfMissing: boolean }
  scopes: BotSyncScopes
  bot?: unknown
  files: BotSyncPayloadFile[]
  sessions: BotSyncSession[]
  items: unknown[]
  skipped: BotSyncSkippedEntry[]
}

type ManifestFile = { relativePath: string; size: number }
type ManifestSession = {
  sessionId: string
  recordSize: number
  itemsSize: number
  chatState: BotSyncRow
}

type PackageManifest = {
  formatVersion: number
  source: { botId: string; botName: string }
  target: { botId: string; createIfMissing: boolean }
  scopes: BotSyncScopes
  bot?: unknown
  skipped: BotSyncSkippedEntry[]
  files: ManifestFile[]
  sessions: ManifestSession[]
  itemsSize: number
}

export function addBotSyncSkipped(
  skipped: BotSyncSkippedEntry[],
  category: BotSyncSkippedCategory,
  ref: string,
  reason: string,
  count = 1
): void {
  if (skipped.length >= 100) {
    const summary = skipped.find(
      (entry) => entry.ref === '*' && entry.reason === 'more' && entry.category === category
    )
    if (summary) {
      summary.count += count
    } else {
      skipped.push({ category, count, ref: '*', reason: 'more' })
    }
    return
  }
  skipped.push({
    category,
    count,
    ref: ref.slice(0, 200),
    reason: reason.slice(0, 80)
  })
}

function invalidPackage(message: string): BotSyncError {
  return new BotSyncError('bot_sync_failed', message)
}

function isBotSyncRowValue(value: unknown): boolean {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value === null
  ) {
    return true
  }
  if (!isRecord(value)) {
    return false
  }
  const keys = Object.keys(value)
  return keys.length === 1 && keys[0] === 'b64' && typeof value.b64 === 'string'
}

export function parseBotSyncRow(value: unknown): BotSyncRow | null {
  if (!isRecord(value)) {
    return null
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key.length === 0 || key.length > 128 || !isBotSyncRowValue(entry)) {
      return null
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every column value was checked above.
  return value as BotSyncRow
}

async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  buffer: Buffer,
  position: number
): Promise<number> {
  let written = 0
  while (written < buffer.length) {
    const result = await handle.write(buffer, written, buffer.length - written, position + written)
    if (result.bytesWritten <= 0) {
      throw invalidPackage('The bot sync package could not be written.')
    }
    written += result.bytesWritten
  }
  return position + written
}

async function writeBody(
  bodyPath: string,
  payload: BotSyncPayload
): Promise<{
  files: ManifestFile[]
  sessions: ManifestSession[]
  itemsSize: number
  bodyBytes: number
}> {
  const handle = await open(bodyPath, 'w')
  let position = 0
  try {
    const files: ManifestFile[] = []
    for (const file of payload.files) {
      if (file.data.length > MAX_ENTRY_BYTES) {
        throw invalidPackage('A bot home file is too large to sync.')
      }
      position = await writeAll(handle, file.data, position)
      files.push({ relativePath: file.relativePath, size: file.data.length })
    }
    const sessions: ManifestSession[] = []
    for (const session of payload.sessions) {
      const record = Buffer.from(session.recordJson, 'utf8')
      if (record.length > MAX_ENTRY_BYTES) {
        throw invalidPackage('A chat session record is too large to sync.')
      }
      const items = Buffer.from(JSON.stringify(session.items), 'utf8')
      if (items.length > MAX_ENTRY_BYTES) {
        throw invalidPackage('A chat session has too many messages to sync in one piece.')
      }
      position = await writeAll(handle, record, position)
      position = await writeAll(handle, items, position)
      sessions.push({
        sessionId: session.sessionId,
        recordSize: record.length,
        itemsSize: items.length,
        chatState: session.chatState
      })
    }
    const itemsBytes = Buffer.from(JSON.stringify(payload.items), 'utf8')
    if (itemsBytes.length > MAX_ENTRY_BYTES) {
      throw invalidPackage('The bot items are too large to sync in one piece.')
    }
    position = await writeAll(handle, itemsBytes, position)
    return { files, sessions, itemsSize: itemsBytes.length, bodyBytes: position }
  } finally {
    await handle.close()
  }
}

export async function writeBotSyncPackageFile(
  packagePath: string,
  payload: BotSyncPayload
): Promise<{ totalBytes: number; sha256: string }> {
  const bodyPath = `${packagePath}.body`
  try {
    await mkdir(dirname(packagePath), { recursive: true })
    const body = await writeBody(bodyPath, payload)
    const manifest: PackageManifest = {
      formatVersion: BOT_SYNC_PACKAGE_FORMAT_VERSION,
      source: payload.source,
      target: payload.target,
      scopes: payload.scopes,
      ...(payload.bot === undefined ? {} : { bot: payload.bot }),
      skipped: payload.skipped,
      files: body.files,
      sessions: body.sessions,
      itemsSize: body.itemsSize
    }
    const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8')
    const header = Buffer.alloc(HEADER_BYTES)
    MAGIC.copy(header, 0)
    header.writeUInt32LE(BOT_SYNC_PACKAGE_FORMAT_VERSION, MAGIC.length)
    header.writeBigUInt64LE(BigInt(manifestBytes.length), MAGIC.length + 4)
    const hash = createHash('sha256')
    hash.update(header)
    hash.update(manifestBytes)
    const handle = await open(packagePath, 'w')
    let position = 0
    try {
      position = await writeAll(handle, header, position)
      position = await writeAll(handle, manifestBytes, position)
      const bodyStream = createReadStream(bodyPath, { highWaterMark: BOT_SYNC_PACKAGE_CHUNK_BYTES })
      for await (const chunk of bodyStream) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
        hash.update(bytes)
        position = await writeAll(handle, bytes, position)
      }
    } finally {
      await handle.close()
    }
    return { totalBytes: position, sha256: hash.digest('hex') }
  } catch (error) {
    await rm(packagePath, { force: true }).catch(() => undefined)
    throw error
  } finally {
    await rm(bodyPath, { force: true }).catch(() => undefined)
  }
}

class PackageStreamReader {
  private readonly iterator: AsyncIterator<Buffer>
  private current: Buffer = Buffer.alloc(0)
  private offset = 0

  constructor(stream: Readable) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Readable's async iterator yields Buffer chunks.
    this.iterator = stream[Symbol.asyncIterator]() as AsyncIterator<Buffer>
  }

  async readOrNull(length: number): Promise<Buffer | null> {
    if (!Number.isSafeInteger(length) || length < 0 || length > MAX_ENTRY_BYTES) {
      throw invalidPackage('The synced bot package contained an invalid entry size.')
    }
    if (length === 0) {
      return Buffer.alloc(0)
    }
    const out = Buffer.alloc(length)
    let written = 0
    while (written < length) {
      if (this.offset >= this.current.length) {
        const next = await this.iterator.next()
        if (next.done) {
          if (written === 0) {
            return null
          }
          throw invalidPackage('The synced bot package ended unexpectedly.')
        }
        const value: unknown = next.value
        this.current = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array)
        this.offset = 0
      }
      const available = Math.min(length - written, this.current.length - this.offset)
      this.current.copy(out, written, this.offset, this.offset + available)
      this.offset += available
      written += available
    }
    return out
  }

  async readExact(length: number): Promise<Buffer> {
    const bytes = await this.readOrNull(length)
    if (!bytes) {
      throw invalidPackage('The synced bot package ended unexpectedly.')
    }
    return bytes
  }

  async atEnd(): Promise<boolean> {
    return (await this.readOrNull(1)) === null
  }
}

function requireString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw invalidPackage(`The synced bot package had an invalid ${label}.`)
  }
  return value
}

function requireSize(value: unknown, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_ENTRY_BYTES
  ) {
    throw invalidPackage(`The synced bot package had an invalid ${label}.`)
  }
  return value
}

function requireBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') {
    throw invalidPackage(`The synced bot package had an invalid ${label}.`)
  }
  return value
}

function parseManifest(value: unknown): PackageManifest {
  if (!isRecord(value)) {
    throw invalidPackage('The synced bot package manifest was not valid.')
  }
  if (value.formatVersion !== BOT_SYNC_PACKAGE_FORMAT_VERSION) {
    throw invalidPackage('This bot sync package version is not supported.')
  }
  const source = isRecord(value.source) ? value.source : null
  const target = isRecord(value.target) ? value.target : null
  const scopes = isRecord(value.scopes) ? value.scopes : null
  if (!source || !target || !scopes) {
    throw invalidPackage('The synced bot package manifest was not valid.')
  }
  for (const scope of ['conversations', 'botConfig', 'items', 'projects'] as const) {
    requireBoolean(scopes[scope], `scope ${scope}`)
  }
  if (typeof scopes.conversations !== 'boolean') {
    throw invalidPackage('The synced bot package manifest was not valid.')
  }
  const files: ManifestFile[] = []
  if (!Array.isArray(value.files) || !Array.isArray(value.sessions)) {
    throw invalidPackage('The synced bot package manifest was not valid.')
  }
  for (const raw of value.files) {
    if (!isRecord(raw)) {
      throw invalidPackage('The synced bot package manifest was not valid.')
    }
    const relativePath = requireString(raw.relativePath, 'file path', 400)
    if (!isBotSyncHomePath(relativePath)) {
      throw invalidPackage('The synced bot package contained an invalid file path.')
    }
    files.push({ relativePath, size: requireSize(raw.size, 'file size') })
  }
  const sessions: ManifestSession[] = []
  for (const raw of value.sessions) {
    if (!isRecord(raw)) {
      throw invalidPackage('The synced bot package manifest was not valid.')
    }
    const chatState = parseBotSyncRow(raw.chatState)
    if (!chatState) {
      throw invalidPackage('The synced bot package had an invalid chat state.')
    }
    sessions.push({
      sessionId: requireString(raw.sessionId, 'session id', 256),
      recordSize: requireSize(raw.recordSize, 'session size'),
      itemsSize: requireSize(raw.itemsSize, 'session items size'),
      chatState
    })
  }
  const skipped: BotSyncSkippedEntry[] = []
  if (value.skipped !== undefined) {
    if (!Array.isArray(value.skipped)) {
      throw invalidPackage('The synced bot package manifest was not valid.')
    }
    for (const raw of value.skipped) {
      if (
        !isRecord(raw) ||
        typeof raw.category !== 'string' ||
        !SKIPPED_CATEGORIES.has(raw.category)
      ) {
        throw invalidPackage('The synced bot package manifest was not valid.')
      }
      const count = raw.count
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw invalidPackage('The synced bot package manifest was not valid.')
      }
      skipped.push({
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: category was checked against SKIPPED_CATEGORIES above.
        category: raw.category as BotSyncSkippedCategory,
        count,
        ref: typeof raw.ref === 'string' ? raw.ref.slice(0, 200) : '*',
        reason: typeof raw.reason === 'string' ? raw.reason.slice(0, 80) : 'skipped'
      })
    }
  }
  const manifest: PackageManifest = {
    formatVersion: BOT_SYNC_PACKAGE_FORMAT_VERSION,
    source: {
      botId: requireString(source.botId, 'source bot id', 256),
      botName: typeof source.botName === 'string' ? source.botName.slice(0, 200) : ''
    },
    target: {
      botId: requireString(target.botId, 'target bot id', 256),
      createIfMissing: requireBoolean(target.createIfMissing, 'target create flag')
    },
    scopes: {
      conversations: scopes.conversations as boolean,
      botConfig: scopes.botConfig as boolean,
      items: scopes.items as boolean,
      projects: scopes.projects as boolean
    },
    skipped,
    files,
    sessions,
    itemsSize: requireSize(value.itemsSize, 'items size')
  }
  if (value.bot !== undefined) {
    manifest.bot = value.bot
  }
  return manifest
}

function parseRowArray(raw: Buffer, skipped: BotSyncSkippedEntry[], ref: string): BotSyncRow[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.toString('utf8'))
  } catch {
    addBotSyncSkipped(skipped, 'messages', ref, 'invalid-row')
    return []
  }
  if (!Array.isArray(parsed)) {
    addBotSyncSkipped(skipped, 'messages', ref, 'invalid-row')
    return []
  }
  const rows: BotSyncRow[] = []
  for (const entry of parsed) {
    const row = parseBotSyncRow(entry)
    if (row) {
      rows.push(row)
    } else {
      addBotSyncSkipped(skipped, 'messages', ref, 'unsupported-row')
    }
  }
  return rows
}

export async function readBotSyncPackageFile(packagePath: string): Promise<BotSyncPayload> {
  const stream = createReadStream(packagePath, { highWaterMark: BOT_SYNC_PACKAGE_CHUNK_BYTES })
  const reader = new PackageStreamReader(stream)
  try {
    const header = await reader.readExact(HEADER_BYTES)
    if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
      throw invalidPackage('The synced file was not a bot sync package.')
    }
    if (header.readUInt32LE(MAGIC.length) !== BOT_SYNC_PACKAGE_FORMAT_VERSION) {
      throw invalidPackage('This bot sync package version is not supported.')
    }
    const manifestLengthBig = header.readBigUInt64LE(MAGIC.length + 4)
    if (
      manifestLengthBig > BigInt(MAX_MANIFEST_BYTES) ||
      manifestLengthBig > BigInt(BOT_SYNC_PACKAGE_MAX_BYTES)
    ) {
      throw invalidPackage('The synced bot package manifest was too large.')
    }
    const manifestBytes = await reader.readExact(Number(manifestLengthBig))
    let manifestValue: unknown
    try {
      manifestValue = JSON.parse(manifestBytes.toString('utf8'))
    } catch {
      throw invalidPackage('The synced bot package manifest was not valid.')
    }
    const manifest = parseManifest(manifestValue)
    const skipped: BotSyncSkippedEntry[] = [...manifest.skipped]
    const files: BotSyncPayloadFile[] = []
    for (const file of manifest.files) {
      const data = await reader.readExact(file.size)
      files.push({ relativePath: file.relativePath, data })
    }
    const sessions: BotSyncSession[] = []
    for (const session of manifest.sessions) {
      const recordBytes = await reader.readExact(session.recordSize)
      const itemsBytes = await reader.readExact(session.itemsSize)
      const items = parseRowArray(itemsBytes, skipped, session.sessionId)
      if (items.length === 0) {
        addBotSyncSkipped(skipped, 'sessions', session.sessionId, 'unsupported-items')
        continue
      }
      sessions.push({
        sessionId: session.sessionId,
        recordJson: recordBytes.toString('utf8'),
        chatState: session.chatState,
        items
      })
    }
    const itemsBytes = await reader.readExact(manifest.itemsSize)
    if (!(await reader.atEnd())) {
      throw invalidPackage('The synced bot package had unexpected trailing data.')
    }
    let items: unknown[] = []
    try {
      const parsedItems: unknown = JSON.parse(itemsBytes.toString('utf8'))
      if (Array.isArray(parsedItems)) {
        items = parsedItems
      } else {
        addBotSyncSkipped(skipped, 'items', 'package', 'invalid-items')
      }
    } catch {
      addBotSyncSkipped(skipped, 'items', 'package', 'invalid-items')
    }
    return {
      source: manifest.source,
      target: manifest.target,
      scopes: manifest.scopes,
      ...(manifest.bot === undefined ? {} : { bot: manifest.bot }),
      files,
      sessions,
      items,
      skipped
    }
  } finally {
    stream.destroy()
  }
}
