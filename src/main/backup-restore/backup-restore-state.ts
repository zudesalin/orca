import { randomUUID } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname } from 'node:path'
import {
  BackupExportRecordSchema,
  BackupPendingRestoreSchema,
  BackupRestoreResultSchema,
  type BackupExportRecord,
  type BackupPendingRestore,
  type BackupRestoreResultRecord,
  type BackupRestoreStatus
} from '../../shared/backup-restore/backup-restore-contract'
import { BackupRestoreError } from './backup-restore-errors'
import { getBackupRestorePaths, type BackupRestorePaths } from './backup-restore-paths'
import { errorCode, isRecord } from './backup-restore-value'

type ActiveOperation = {
  kind: 'export' | 'restore'
  token: symbol
}

let activeOperation: ActiveOperation | null = null

export function beginBackupRestoreOperation(kind: 'export' | 'restore'): () => void {
  if (activeOperation) {
    throw new BackupRestoreError('busy')
  }
  const token = Symbol(kind)
  activeOperation = { kind, token }
  return () => {
    if (activeOperation?.token === token) {
      activeOperation = null
    }
  }
}

export function getActiveBackupRestoreOperation(): 'export' | 'restore' | null {
  return activeOperation?.kind ?? null
}

export function readJsonFileSync(path: string): unknown {
  if (!existsSync(path)) {
    return null
  }
  try {
    return JSON.parse(readFileSync(path, 'utf-8'))
  } catch {
    return null
  }
}

export function writeJsonFileAtomicSync(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmpPath = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(tmpPath, `${JSON.stringify(value, null, 2)}\n`, 'utf-8')
    const fd = openSync(tmpPath, 'r+')
    try {
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    try {
      renameSync(tmpPath, path)
    } catch (error) {
      const code = errorCode(error)
      if (code === 'EEXIST' || code === 'EPERM' || code === 'EBUSY') {
        rmSync(path, { force: true })
        renameSync(tmpPath, path)
      } else {
        throw error
      }
    }
  } finally {
    rmSync(tmpPath, { force: true })
  }
}

function parsePendingMarker(raw: unknown): BackupPendingRestore | null {
  const parsed = BackupPendingRestoreSchema.safeParse(raw)
  return parsed.success ? parsed.data : null
}

export function readPendingRaw(paths: BackupRestorePaths): unknown {
  if (!existsSync(paths.pendingFile)) {
    return null
  }
  return readJsonFileSync(paths.pendingFile)
}

export function readPendingMarker(paths: BackupRestorePaths): BackupPendingRestore | null {
  return parsePendingMarker(readPendingRaw(paths))
}

export function writePendingMarker(paths: BackupRestorePaths, marker: BackupPendingRestore): void {
  writeJsonFileAtomicSync(paths.pendingFile, marker)
}

export function removePendingMarker(paths: BackupRestorePaths): void {
  rmSync(paths.pendingFile, { force: true })
}

export function readExportRecord(paths: BackupRestorePaths): BackupExportRecord | undefined {
  const raw = readJsonFileSync(paths.statusFile)
  if (!isRecord(raw)) {
    return undefined
  }
  const parsed = BackupExportRecordSchema.safeParse(raw.lastExport)
  return parsed.success ? parsed.data : undefined
}

export function writeExportRecord(paths: BackupRestorePaths, record: BackupExportRecord): void {
  writeJsonFileAtomicSync(paths.statusFile, { lastExport: record })
}

export function readRestoreResult(
  paths: BackupRestorePaths
): BackupRestoreResultRecord | undefined {
  const parsed = BackupRestoreResultSchema.safeParse(readJsonFileSync(paths.resultFile))
  return parsed.success ? parsed.data : undefined
}

export function writeRestoreResult(
  paths: BackupRestorePaths,
  result: BackupRestoreResultRecord
): void {
  writeJsonFileAtomicSync(paths.resultFile, result)
}

export function getBackupRestoreStatus(options: { userDataPath: string }): BackupRestoreStatus {
  const paths = getBackupRestorePaths(options.userDataPath)
  const pending = readPendingMarker(paths)
  const pendingVisible = pending && pending.phase !== 'applied' ? pending : undefined
  return {
    busy: activeOperation !== null,
    activeOperation: activeOperation?.kind ?? null,
    lastExport: readExportRecord(paths),
    lastRestore: readRestoreResult(paths),
    ...(pendingVisible
      ? {
          pendingRestore: {
            backupPath: pendingVisible.backupPath,
            preparedAt: pendingVisible.preparedAt,
            safetyBackupPath: pendingVisible.safetyBackupPath,
            summary: pendingVisible.summary
          }
        }
      : {})
  }
}
