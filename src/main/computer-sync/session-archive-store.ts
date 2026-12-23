import { mkdir, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import {
  isSafeSessionArchiveId,
  parseSessionPartPayload,
  sessionSummaryOf,
  type SessionArchive,
  type SessionArchiveSummary,
  type SessionPartPayload
} from '../../shared/computer-sync/computer-sync-session'

type CachedPart = { mtimeMs: number; size: number; payload: SessionPartPayload }
type PartFile = {
  file: string
  payload: SessionPartPayload
}

const PART_FILE_PATTERN = /^part-(0|[1-9][0-9]{0,5})\.json$/u

function completeSnapshot(parts: readonly SessionPartPayload[]): SessionPartPayload[] | null {
  const first = parts[0]
  if (!first) {
    return null
  }
  if (parts.length !== first.totalParts) {
    return null
  }
  const ordered: SessionPartPayload[] = []
  for (let index = 0; index < first.totalParts; index += 1) {
    const part = parts.find((entry) => entry.partIndex === index)
    if (!part || part.snapshotHash !== first.snapshotHash || part.totalParts !== first.totalParts) {
      return null
    }
    ordered.push(part)
  }
  const itemCount = ordered.reduce((total, part) => total + part.items.length, 0)
  return itemCount === first.itemCount ? ordered : null
}

/** On-disk store for completed bot chat archive parts; also shared by the viewer RPC. */
export class SessionArchiveStore {
  private readonly partCache = new Map<string, CachedPart>()

  constructor(readonly root: string) {}

  private sessionDir(sessionId: string): string {
    return join(this.root, sessionId)
  }

  private partFile(sessionId: string, partIndex: number): string {
    return join(this.sessionDir(sessionId), `part-${partIndex}.json`)
  }

  private async writePartFile(sessionId: string, payload: SessionPartPayload): Promise<void> {
    await mkdir(this.sessionDir(sessionId), { recursive: true })
    const file = this.partFile(sessionId, payload.partIndex)
    const json = JSON.stringify(payload)
    const temp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(temp, json, 'utf8')
    try {
      await rename(temp, file)
    } catch {
      await rm(temp, { force: true })
      await writeFile(file, json, 'utf8')
    }
    const stats = await stat(file).catch(() => null)
    this.partCache.set(file, {
      mtimeMs: stats?.mtimeMs ?? 0,
      size: stats?.size ?? Buffer.byteLength(json, 'utf8'),
      payload
    })
  }

  async writePart(
    sessionId: string,
    partIndex: number,
    payload: SessionPartPayload
  ): Promise<void> {
    if (!isSafeSessionArchiveId(sessionId)) {
      throw new Error('invalid_session_archive_id')
    }
    if (payload.sessionId !== sessionId || payload.partIndex !== partIndex) {
      throw new Error('session_part_mismatch')
    }
    await this.writePartFile(sessionId, payload)
  }

  async replaceSessionParts(
    sessionId: string,
    payloads: readonly SessionPartPayload[]
  ): Promise<void> {
    if (!isSafeSessionArchiveId(sessionId)) {
      throw new Error('invalid_session_archive_id')
    }
    if (payloads.length === 0) {
      await this.deleteSession(sessionId)
      return
    }
    const directory = this.sessionDir(sessionId)
    await mkdir(directory, { recursive: true })
    for (const payload of payloads) {
      if (payload.sessionId !== sessionId) {
        throw new Error('session_part_mismatch')
      }
      await this.writePartFile(sessionId, payload)
    }
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isFile()) {
        continue
      }
      const match = PART_FILE_PATTERN.exec(entry.name)
      if (!match) {
        continue
      }
      if (Number(match[1]) < payloads.length) {
        continue
      }
      const file = join(directory, entry.name)
      await rm(file, { force: true })
      this.partCache.delete(file)
    }
  }

  async deletePart(sessionId: string, partIndex: number): Promise<void> {
    if (!isSafeSessionArchiveId(sessionId)) {
      return
    }
    const file = this.partFile(sessionId, partIndex)
    await rm(file, { force: true })
    this.partCache.delete(file)
    await rmdir(this.sessionDir(sessionId)).catch(() => undefined)
  }

  async deleteSession(sessionId: string): Promise<void> {
    if (!isSafeSessionArchiveId(sessionId)) {
      return
    }
    await rm(this.sessionDir(sessionId), { recursive: true, force: true })
    const prefix = `${this.sessionDir(sessionId)}${sep}`
    for (const file of this.partCache.keys()) {
      if (file.startsWith(prefix)) {
        this.partCache.delete(file)
      }
    }
  }

  private async readCachedPart(file: string): Promise<SessionPartPayload | null> {
    const stats = await stat(file).catch(() => null)
    if (!stats) {
      this.partCache.delete(file)
      return null
    }
    const cached = this.partCache.get(file)
    if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
      return cached.payload
    }
    try {
      const payload = parseSessionPartPayload(JSON.parse(await readFile(file, 'utf8')))
      if (payload) {
        this.partCache.set(file, { mtimeMs: stats.mtimeMs, size: stats.size, payload })
        return payload
      }
    } catch {
      // A half-written or foreign file is ignored; atomic renames keep complete parts readable.
    }
    this.partCache.delete(file)
    return null
  }

  private async listSessionParts(sessionId: string): Promise<PartFile[]> {
    if (!isSafeSessionArchiveId(sessionId)) {
      return []
    }
    const directory = this.sessionDir(sessionId)
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    const parts: PartFile[] = []
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue
      }
      const match = PART_FILE_PATTERN.exec(entry.name)
      if (!match) {
        continue
      }
      const file = join(directory, entry.name)
      const payload = await this.readCachedPart(file)
      if (!payload || payload.sessionId !== sessionId || payload.partIndex !== Number(match[1])) {
        continue
      }
      parts.push({ file, payload })
    }
    return parts
  }

  async listParts(): Promise<PartFile[]> {
    const entries = await readdir(this.root, { withFileTypes: true }).catch(() => [])
    const parts: PartFile[] = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !isSafeSessionArchiveId(entry.name)) {
        continue
      }
      parts.push(...(await this.listSessionParts(entry.name)))
    }
    return parts
  }

  async hasCompleteSnapshot(sessionId: string, snapshotHash: string): Promise<boolean> {
    const matching = (await this.listSessionParts(sessionId))
      .map((entry) => entry.payload)
      .filter((payload) => payload.snapshotHash === snapshotHash)
    return completeSnapshot(matching) !== null
  }

  async listSummaries(): Promise<SessionArchiveSummary[]> {
    const bySession = new Map<string, Map<string, SessionPartPayload[]>>()
    for (const { payload } of await this.listParts()) {
      const snapshots = bySession.get(payload.sessionId) ?? new Map()
      bySession.set(payload.sessionId, snapshots)
      const parts = snapshots.get(payload.snapshotHash) ?? []
      snapshots.set(payload.snapshotHash, parts)
      parts.push(payload)
    }
    const summaries: SessionArchiveSummary[] = []
    for (const snapshots of bySession.values()) {
      let best: SessionPartPayload | null = null
      for (const parts of snapshots.values()) {
        const complete = completeSnapshot(parts)
        const first = complete?.[0]
        if (first && (!best || first.updatedAt > best.updatedAt)) {
          best = first
        }
      }
      if (best) {
        summaries.push(sessionSummaryOf(best))
      }
    }
    return summaries.sort(
      (left, right) => right.updatedAt - left.updatedAt || left.title.localeCompare(right.title)
    )
  }

  async readArchive(sessionId: string): Promise<SessionArchive | null> {
    const parts = (await this.listSessionParts(sessionId)).map((entry) => entry.payload)
    const snapshots = new Map<string, SessionPartPayload[]>()
    for (const part of parts) {
      const group = snapshots.get(part.snapshotHash) ?? []
      snapshots.set(part.snapshotHash, group)
      group.push(part)
    }
    let best: SessionPartPayload[] | null = null
    for (const group of snapshots.values()) {
      const complete = completeSnapshot(group)
      if (complete && (!best || complete[0]!.updatedAt > best[0]!.updatedAt)) {
        best = complete
      }
    }
    if (!best) {
      return null
    }
    return {
      ...sessionSummaryOf(best[0]!),
      items: best.flatMap((part) => part.items)
    }
  }
}
