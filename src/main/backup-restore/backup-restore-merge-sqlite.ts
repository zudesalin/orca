import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import SyncDatabase from '../sqlite/sync-database'
import { removeSqliteSidecars } from './backup-sqlite'
import {
  checkpointBestEffort,
  copyDatabaseWithValidSidecars,
  resetTargetToSource
} from './backup-restore-merge-profile'
import {
  createBackupMergeStats,
  timestampValue,
  type BackupMergeStats
} from './backup-restore-merge-state'

function quoteIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`
}

type ColumnInfo = {
  name: string
  hidden: number
  pk: number
  type: string
}

function readColumns(db: SyncDatabase, table: string): ColumnInfo[] {
  return db
    .prepare(`PRAGMA table_xinfo(${quoteIdentifier(table)})`)
    .all()
    .map((row) => ({
      name: String(row.name),
      hidden: Number(row.hidden ?? 0),
      pk: Number(row.pk ?? 0),
      type: String(row.type ?? '')
    }))
}

function isTimestampColumn(name: string): boolean {
  const lower = name.toLowerCase()
  if (lower === 'ts' || lower === 'timestamp' || lower === 'at') {
    return true
  }
  if (lower.endsWith('_at')) {
    return true
  }
  return /[a-z]At$/u.test(name)
}

function rowRecency(row: Record<string, unknown>, columns: readonly string[]): number | null {
  let newest: number | null = null
  for (const column of columns) {
    const parsed = timestampValue(row[column])
    if (parsed !== null && (newest === null || parsed > newest)) {
      newest = parsed
    }
  }
  return newest
}

function bindValue(value: unknown): null | number | bigint | string | Uint8Array {
  if (value === null || value === undefined) {
    return null
  }
  if (
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    typeof value === 'string' ||
    value instanceof Uint8Array
  ) {
    return value
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  return String(value)
}

type TableMetaRow = { name: string; sql: string | null }

const VIRTUAL_TABLE_NAME_PATTERN =
  /^\s*CREATE\s+VIRTUAL\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([^\s(]+))/iu

function virtualTableName(sql: string): string | null {
  const match = VIRTUAL_TABLE_NAME_PATTERN.exec(sql)
  if (!match) {
    return null
  }
  return match[1] ?? match[2] ?? match[3] ?? match[4] ?? null
}

function listBackupTables(db: SyncDatabase): {
  tables: TableMetaRow[]
  virtualNames: string[]
} {
  const rows = db
    .prepare(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map((row) => ({ name: String(row.name), sql: typeof row.sql === 'string' ? row.sql : null }))
  const virtualNames: string[] = []
  for (const row of rows) {
    if (row.sql) {
      const virtual = virtualTableName(row.sql)
      if (virtual) {
        virtualNames.push(virtual)
      }
    }
  }
  return { tables: rows, virtualNames }
}

function isVirtualOrShadowTable(name: string, virtualNames: readonly string[]): boolean {
  return virtualNames.some((virtual) => name === virtual || name.startsWith(`${virtual}_`))
}

function listOutputTableNames(db: SyncDatabase): Set<string> {
  const rows = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
  return new Set(rows.map((row) => String(row.name)))
}

function syncSqliteSequence(output: SyncDatabase, backup: SyncDatabase): void {
  try {
    const backupTables = new Set(
      output
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
        .all()
    )
    if (backupTables.size === 0) {
      return
    }
    const backupHasSequence = backup
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'")
      .all()
    if (backupHasSequence.length === 0) {
      return
    }
    const sequences = backup.prepare('SELECT name, seq FROM sqlite_sequence').all()
    for (const row of sequences) {
      const name = String(row.name)
      const seq = Number(row.seq)
      if (!Number.isFinite(seq) || seq <= 0) {
        continue
      }
      const existing = output.prepare('SELECT seq FROM sqlite_sequence WHERE name = ?').get(name)
      if (existing) {
        if (seq > Number(existing.seq)) {
          output.prepare('UPDATE sqlite_sequence SET seq = ? WHERE name = ?').run(seq, name)
        }
      } else {
        output.prepare('INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)').run(name, seq)
      }
    }
  } catch {
    // sqlite_sequence is absent for databases without AUTOINCREMENT tables.
  }
}

/**
 * Merges backup rows into a copy of the live SQLite database. Rows keyed by primary key keep the
 * newer timestamped version (local on ties or when timestamps are missing); missing backup rows
 * are inserted. Tables without a primary key only import into an empty local table.
 */
export function mergeSqliteDatabaseFile(params: {
  liveDatabasePath: string
  backupDatabasePath: string
  outputDatabasePath: string
  stats?: BackupMergeStats
}): { stats: BackupMergeStats; tablesMerged: number } {
  const { liveDatabasePath, backupDatabasePath, outputDatabasePath } = params
  const stats = params.stats ?? createBackupMergeStats()
  mkdirSync(dirname(outputDatabasePath), { recursive: true })
  copyDatabaseWithValidSidecars(liveDatabasePath, outputDatabasePath)
  let backup: SyncDatabase | null = null
  let output: SyncDatabase | null = null
  let transactionOpen = false
  try {
    backup = new SyncDatabase(backupDatabasePath, { readonly: true, timeout: 5000 })
    try {
      output = new SyncDatabase(outputDatabasePath, { timeout: 5000 })
      const check = output.prepare('PRAGMA quick_check').all()
      if (check.length !== 1 || Object.values(check[0] ?? {})[0] !== 'ok') {
        throw new Error('Live database copy failed integrity check')
      }
    } catch {
      output?.close()
      output = null
      resetTargetToSource(liveDatabasePath, outputDatabasePath)
      output = new SyncDatabase(outputDatabasePath, { timeout: 5000 })
    }
    output.exec('PRAGMA busy_timeout = 5000')
    output.exec('PRAGMA foreign_keys = OFF')
    const { tables: backupTables, virtualNames } = listBackupTables(backup)
    const outputTables = listOutputTableNames(output)
    output.exec('BEGIN IMMEDIATE')
    transactionOpen = true
    for (const [tableIndex, table] of backupTables.entries()) {
      if (!table.sql || isVirtualOrShadowTable(table.name, virtualNames)) {
        continue
      }
      const savepointName = `merge_table_${tableIndex}`
      let localAdded = 0
      let localUpdated = 0
      let localKept = 0
      let createdNow = false
      output.exec(`SAVEPOINT ${savepointName}`)
      try {
        if (!outputTables.has(table.name)) {
          output.exec(table.sql)
          createdNow = true
        }
        const backupColumns = readColumns(backup, table.name).filter(
          (column) => column.hidden === 0
        )
        const outputColumns = readColumns(output, table.name).filter(
          (column) => column.hidden === 0
        )
        const outputColumnNames = new Set(outputColumns.map((column) => column.name))
        const columns = backupColumns
          .map((column) => column.name)
          .filter((name) => outputColumnNames.has(name))
        if (columns.length === 0) {
          output.exec(`RELEASE ${savepointName}`)
          if (createdNow) {
            outputTables.add(table.name)
            stats.tablesCreated += 1
          }
          continue
        }
        const outputPkNames = new Set(
          outputColumns
            .filter((column) => column.pk > 0)
            .sort((a, b) => a.pk - b.pk)
            .map((column) => column.name)
        )
        const pkColumns = backupColumns
          .filter((column) => column.pk > 0)
          .sort((a, b) => a.pk - b.pk)
          .map((column) => column.name)
          .filter((name) => outputPkNames.has(name))
        const quotedColumns = columns.map(quoteIdentifier).join(', ')
        const timestampColumns = columns.filter(isTimestampColumn)
        let hadRows = false
        if (pkColumns.length === 0) {
          const countRow = output
            .prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table.name)}`)
            .get()
          const localCount = Number(Object.values(countRow ?? {})[0] ?? 0)
          if (localCount === 0) {
            const placeholders = columns.map(() => '?').join(', ')
            const insert = output.prepare(
              `INSERT INTO ${quoteIdentifier(table.name)} (${quotedColumns}) VALUES (${placeholders})`
            )
            for (const row of backup
              .prepare(`SELECT ${quotedColumns} FROM ${quoteIdentifier(table.name)}`)
              .iterate()) {
              insert.run(...columns.map((column) => bindValue(row[column])))
              hadRows = true
              localAdded += 1
            }
          } else {
            const backupCountRow = backup
              .prepare(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table.name)}`)
              .get()
            localKept += Number(Object.values(backupCountRow ?? {})[0] ?? 0)
          }
        } else {
          const pkWhere = pkColumns.map((column) => `${quoteIdentifier(column)} = ?`).join(' AND ')
          const selectLocal = output.prepare(
            `SELECT ${quotedColumns} FROM ${quoteIdentifier(table.name)} WHERE ${pkWhere}`
          )
          const insert = output.prepare(
            `INSERT INTO ${quoteIdentifier(table.name)} (${quotedColumns}) VALUES (${columns.map(() => '?').join(', ')})`
          )
          const updateColumns = columns.filter((column) => !pkColumns.includes(column))
          const update =
            updateColumns.length > 0
              ? output.prepare(
                  `UPDATE ${quoteIdentifier(table.name)} SET ${updateColumns
                    .map((column) => `${quoteIdentifier(column)} = ?`)
                    .join(', ')} WHERE ${pkWhere}`
                )
              : null
          for (const backupRow of backup
            .prepare(`SELECT ${quotedColumns} FROM ${quoteIdentifier(table.name)}`)
            .iterate()) {
            hadRows = true
            const pkValues = pkColumns.map((column) => backupRow[column])
            if (pkValues.some((value) => value === null || value === undefined)) {
              continue
            }
            const localRow = selectLocal.get(...pkValues.map((value) => bindValue(value)))
            if (!localRow) {
              insert.run(...columns.map((column) => bindValue(backupRow[column])))
              localAdded += 1
              continue
            }
            if (timestampColumns.length > 0 && update) {
              const backupTime = rowRecency(backupRow, timestampColumns)
              const localTime = rowRecency(localRow, timestampColumns)
              if (backupTime !== null && localTime !== null && backupTime > localTime) {
                update.run(
                  ...updateColumns.map((column) => bindValue(backupRow[column])),
                  ...pkValues.map((value) => bindValue(value))
                )
                localUpdated += 1
                continue
              }
            }
            localKept += 1
          }
        }
        output.exec(`RELEASE ${savepointName}`)
        if (createdNow) {
          outputTables.add(table.name)
          stats.tablesCreated += 1
        }
        stats.rowsAdded += localAdded
        stats.rowsUpdated += localUpdated
        stats.rowsKeptLocal += localKept
        if (hadRows) {
          stats.tablesMerged += 1
        }
      } catch {
        try {
          output.exec(`ROLLBACK TO ${savepointName}`)
          output.exec(`RELEASE ${savepointName}`)
        } catch {
          // The outer transaction still fails if a savepoint cannot be unwound.
          throw new Error('Unable to isolate incompatible table during backup merge')
        }
        stats.tablesSkipped += 1
      }
    }
    syncSqliteSequence(output, backup)
    output.exec('COMMIT')
    transactionOpen = false
    const finalCheck = output.prepare('PRAGMA quick_check').all()
    if (finalCheck.length !== 1 || Object.values(finalCheck[0] ?? {})[0] !== 'ok') {
      throw new Error('Merged database failed integrity check')
    }
    checkpointBestEffort(output)
    return { stats, tablesMerged: stats.tablesMerged }
  } catch (error) {
    if (output && transactionOpen) {
      try {
        output.exec('ROLLBACK')
      } catch {
        // Transaction may already be unwound.
      }
    }
    throw error
  } finally {
    backup?.close()
    output?.close()
    removeSqliteSidecars(outputDatabasePath)
  }
}
