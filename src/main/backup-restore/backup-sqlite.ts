import { createHash } from 'node:crypto'
import { rmSync } from 'node:fs'
import SyncDatabase from '../sqlite/sync-database'
import { BackupRestoreError } from './backup-restore-errors'

const SENSITIVE_SETTINGS_FIELDS = [
  'opencodeSessionCookie',
  'httpProxyUrl',
  'opencodeGoApiKey'
] as const
const SENSITIVE_UI_FIELDS = ['browserKagiSessionLink'] as const
const SENSITIVE_STATE_DOMAINS = ['settings', 'ui', 'sshPtyConsumerRecoveries'] as const
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hashProfileStatePayload(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

export function removeSqliteSidecars(databasePath: string): void {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    rmSync(`${databasePath}${suffix}`, { force: true })
  }
}

function sqliteStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function createSqliteSnapshot(sourcePath: string, snapshotPath: string): void {
  rmSync(snapshotPath, { force: true })
  removeSqliteSidecars(snapshotPath)
  const source = new SyncDatabase(sourcePath, { timeout: 5000 })
  try {
    source.exec('PRAGMA busy_timeout = 5000')
    const normalizedTarget = snapshotPath.replace(/\\/g, '/')
    source.exec(`VACUUM INTO ${sqliteStringLiteral(normalizedTarget)}`)
  } finally {
    source.close()
  }
  removeSqliteSidecars(snapshotPath)
}

export function quickCheckSqlite(snapshotPath: string): boolean {
  let db: SyncDatabase | null = null
  try {
    db = new SyncDatabase(snapshotPath, { readonly: true, timeout: 5000 })
    const rows = db.prepare('PRAGMA quick_check').all()
    return rows.length === 1 && Object.values(rows[0])[0] === 'ok'
  } catch {
    return false
  } finally {
    db?.close()
  }
}

export function assertSqliteSnapshotHealthy(snapshotPath: string): void {
  if (!quickCheckSqlite(snapshotPath)) {
    throw new BackupRestoreError('corrupt-database')
  }
}

function clearSensitiveSettings(settings: Record<string, unknown>, redacted: Set<string>): void {
  for (const field of SENSITIVE_SETTINGS_FIELDS) {
    if (!(field in settings)) {
      continue
    }
    const value = settings[field]
    const wasSecret = value !== undefined && value !== null && value !== ''
    if (wasSecret) {
      redacted.add(`settings.${field}`)
    }
    if (value !== '') {
      settings[field] = ''
    }
  }
}

function clearSensitiveUi(ui: Record<string, unknown>, redacted: Set<string>): void {
  for (const field of SENSITIVE_UI_FIELDS) {
    if (!(field in ui)) {
      continue
    }
    const value = ui[field]
    if (value !== undefined && value !== null && value !== '') {
      redacted.add(`ui.${field}`)
      ui[field] = null
    }
  }
}

function clearSensitiveRecoveries(records: unknown[], redacted: Set<string>): unknown[] {
  let changed = false
  const sanitized = records.map((record) => {
    if (!isPlainObject(record) || !('ownerLease' in record)) {
      return record
    }
    const ownerLease = record.ownerLease
    const wasSecret = ownerLease !== undefined && ownerLease !== null && ownerLease !== ''
    if (wasSecret) {
      redacted.add('sshPtyConsumerRecoveries.ownerLease')
    }
    if (ownerLease !== '') {
      changed = true
      return { ...record, ownerLease: '' }
    }
    return record
  })
  return changed ? sanitized : records
}

export function sanitizeLegacyProfileState(raw: unknown): {
  value: unknown
  redactedSecrets: string[]
} {
  if (!isPlainObject(raw)) {
    return { value: raw, redactedSecrets: [] }
  }
  const value = structuredClone(raw)
  const redacted = new Set<string>()
  if (isPlainObject(value.settings)) {
    clearSensitiveSettings(value.settings, redacted)
  }
  if (isPlainObject(value.ui)) {
    clearSensitiveUi(value.ui, redacted)
  }
  if (Array.isArray(value.sshPtyConsumerRecoveries)) {
    value.sshPtyConsumerRecoveries = clearSensitiveRecoveries(
      value.sshPtyConsumerRecoveries,
      redacted
    )
  }
  return { value, redactedSecrets: [...redacted].sort() }
}

function sanitizeProfileStatePayload(
  domain: string,
  payload: string,
  redacted: Set<string>
): string {
  if (!SENSITIVE_STATE_DOMAINS.some((entry) => entry === domain)) {
    return payload
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(payload)
  } catch {
    throw new BackupRestoreError('profile-state-invalid', domain)
  }
  let next = parsed
  if (domain === 'settings' && isPlainObject(parsed)) {
    const clone = { ...parsed }
    clearSensitiveSettings(clone, redacted)
    next = clone
  } else if (domain === 'ui' && isPlainObject(parsed)) {
    const clone = { ...parsed }
    clearSensitiveUi(clone, redacted)
    next = clone
  } else if (domain === 'sshPtyConsumerRecoveries' && Array.isArray(parsed)) {
    next = clearSensitiveRecoveries(parsed, redacted)
  }
  if (next === parsed) {
    return payload
  }
  return JSON.stringify(next)
}

function tableNames(db: SyncDatabase): Set<string> {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()
  return new Set(
    rows.map((row) => row.name).filter((name): name is string => typeof name === 'string')
  )
}

const PROFILE_STATE_TABLES = ['profile_state_meta', 'profile_state_documents'] as const

/**
 * Validates a profile-state database snapshot, strips protected secret slots and optionally
 * rewrites its profile identity so it can open as the destination active profile.
 */
export function sanitizeProfileStateSnapshot(
  snapshotPath: string,
  options: { destinationProfileId?: string } = {}
): { redactedSecrets: string[] } {
  const db = new SyncDatabase(snapshotPath, { timeout: 5000 })
  try {
    const tables = tableNames(db)
    if (!PROFILE_STATE_TABLES.every((table) => tables.has(table))) {
      throw new BackupRestoreError('profile-state-invalid')
    }
    if (tables.has('profile_state_document_parts_meta')) {
      const splitSensitive = db
        .prepare(
          `SELECT domain FROM profile_state_document_parts_meta WHERE domain IN (${SENSITIVE_STATE_DOMAINS.map(() => '?').join(', ')})`
        )
        .all(...SENSITIVE_STATE_DOMAINS)
      if (splitSensitive.length > 0) {
        throw new BackupRestoreError('profile-state-invalid', 'split secret domain')
      }
    }
    const documents = db
      .prepare('SELECT domain, payload, content_hash FROM profile_state_documents')
      .all()
    const redacted = new Set<string>()
    const updates: { domain: string; payload: string }[] = []
    for (const document of documents) {
      if (
        typeof document.domain !== 'string' ||
        typeof document.payload !== 'string' ||
        typeof document.content_hash !== 'string'
      ) {
        throw new BackupRestoreError('profile-state-invalid')
      }
      if (hashProfileStatePayload(document.payload) !== document.content_hash) {
        throw new BackupRestoreError('profile-state-invalid', document.domain)
      }
      const nextPayload = sanitizeProfileStatePayload(document.domain, document.payload, redacted)
      if (nextPayload !== document.payload) {
        updates.push({ domain: document.domain, payload: nextPayload })
      }
    }
    const profileIdRow = db
      .prepare("SELECT value FROM profile_state_meta WHERE key = 'profile_id'")
      .get()
    if (!profileIdRow || typeof profileIdRow.value !== 'string') {
      throw new BackupRestoreError('profile-state-invalid')
    }
    const nextProfileId = options.destinationProfileId
    const needsProfileIdUpdate = nextProfileId !== undefined && nextProfileId !== profileIdRow.value
    if (updates.length > 0 || needsProfileIdUpdate) {
      db.exec('BEGIN IMMEDIATE')
      try {
        const updateDocument = db.prepare(
          'UPDATE profile_state_documents SET payload = ?, content_hash = ? WHERE domain = ?'
        )
        for (const update of updates) {
          updateDocument.run(update.payload, hashProfileStatePayload(update.payload), update.domain)
        }
        if (needsProfileIdUpdate) {
          db.prepare("UPDATE profile_state_meta SET value = ? WHERE key = 'profile_id'").run(
            nextProfileId
          )
        }
        db.exec('COMMIT')
      } catch (error) {
        try {
          db.exec('ROLLBACK')
        } catch {
          // Transaction may already be unwound by SQLite.
        }
        throw error
      }
    }
    const quickCheck = db.prepare('PRAGMA quick_check').all()
    if (quickCheck.length !== 1 || Object.values(quickCheck[0])[0] !== 'ok') {
      throw new BackupRestoreError('profile-state-invalid')
    }
    return { redactedSecrets: [...redacted].sort() }
  } catch (error) {
    if (error instanceof BackupRestoreError) {
      throw error
    }
    throw new BackupRestoreError('profile-state-invalid')
  } finally {
    db.close()
    removeSqliteSidecars(snapshotPath)
  }
}
