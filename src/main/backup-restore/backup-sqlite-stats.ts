import SyncDatabase from '../sqlite/sync-database'
import type { BackupStats } from '../../shared/backup-restore/backup-restore-contract'
import { isPlainObject } from './backup-sqlite'

export function readProfileStateStats(
  snapshotPath: string
): Pick<BackupStats, 'bots' | 'projects' | 'worktrees'> {
  let db: SyncDatabase | null = null
  const result = { bots: 0, projects: 0, worktrees: 0 }
  try {
    db = new SyncDatabase(snapshotPath, { readonly: true, timeout: 5000 })
    const statement = db.prepare('SELECT payload FROM profile_state_documents WHERE domain = ?')
    const lengthOf = (domain: string): number => {
      const row = statement.get(domain)
      if (typeof row?.payload !== 'string') {
        return 0
      }
      try {
        const parsed: unknown = JSON.parse(row.payload)
        if (Array.isArray(parsed)) {
          return parsed.length
        }
        return isPlainObject(parsed) ? Object.keys(parsed).length : 0
      } catch {
        return 0
      }
    }
    result.bots = lengthOf('bots')
    result.projects = lengthOf('projects')
    result.worktrees = lengthOf('worktreeMeta')
  } catch {
    // Stats are informational; they must not fail a backup.
  } finally {
    db?.close()
  }
  return result
}

export function readTableCount(snapshotPath: string, table: string): number {
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(snapshotPath, { readonly: true, timeout: 5000 })
    const exists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table)
    if (!exists) {
      return 0
    }
    const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get()
    return typeof row?.count === 'number' ? row.count : Number(row?.count ?? 0)
  } catch {
    return 0
  } finally {
    db?.close()
  }
}

export function readLegacyProfileStats(
  value: unknown
): Pick<BackupStats, 'bots' | 'projects' | 'worktrees'> {
  if (!isPlainObject(value)) {
    return { bots: 0, projects: 0, worktrees: 0 }
  }
  const count = (entry: unknown): number => {
    if (Array.isArray(entry)) {
      return entry.length
    }
    return isPlainObject(entry) ? Object.keys(entry).length : 0
  }
  return {
    bots: count(value.bots),
    projects: count(value.projects),
    worktrees: count(value.worktreeMeta)
  }
}
