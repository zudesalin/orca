import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { BackupRestorePaths } from './backup-restore-paths'
import { errorMessage } from './backup-restore-errors'
import { entryExists, isWithinRoot, moveEntrySync } from './backup-restore-fs'
import { readJsonFileSync, writeJsonFileAtomicSync } from './backup-restore-state'
import { isRecord } from './backup-restore-value'

export type JournalOp =
  | { kind: 'move-out'; target: string; rollbackPath: string }
  | { kind: 'place'; target: string }

export type RollbackJournal = {
  schemaVersion: 1
  operationId: string
  ops: JournalOp[]
}

export function cleanupOperation(paths: BackupRestorePaths, operationId: string): void {
  try {
    rmSync(paths.pendingFile, { force: true })
  } catch {
    // Pending cleanup is retried on the next startup if it fails.
  }
  try {
    rmSync(join(paths.operationsRoot, operationId), { recursive: true, force: true })
  } catch {
    // Operation workspace cleanup is best effort after commit.
  }
}

function validateJournalPaths(
  journal: RollbackJournal,
  allowedRoots: readonly string[],
  rollbackDirectory: string
): string | null {
  for (const op of journal.ops) {
    if (!allowedRoots.some((root) => isWithinRoot(root, op.target))) {
      return `Unsafe rollback target: ${op.target}`
    }
    if (op.kind === 'move-out' && !isWithinRoot(rollbackDirectory, op.rollbackPath)) {
      return `Unsafe rollback source: ${op.rollbackPath}`
    }
  }
  return null
}

function parseJournal(raw: unknown, operationId: string): RollbackJournal | null {
  if (!isRecord(raw)) {
    return null
  }
  const record = raw
  if (
    record.schemaVersion !== 1 ||
    record.operationId !== operationId ||
    !Array.isArray(record.ops)
  ) {
    return null
  }
  const ops: JournalOp[] = []
  for (const entry of record.ops) {
    if (!isRecord(entry)) {
      return null
    }
    const op = entry
    if (op.kind === 'place') {
      if (typeof op.target !== 'string') {
        return null
      }
      ops.push({ kind: 'place', target: op.target })
    } else if (op.kind === 'move-out') {
      if (typeof op.target !== 'string' || typeof op.rollbackPath !== 'string') {
        return null
      }
      ops.push({ kind: 'move-out', target: op.target, rollbackPath: op.rollbackPath })
    } else {
      return null
    }
  }
  return { schemaVersion: 1, operationId, ops }
}

export function runRollback(params: {
  journalPath: string
  rollbackDirectory: string
  operationId: string
  allowedRoots: readonly string[]
}): { ok: true } | { ok: false; error: string } {
  if (!entryExists(params.journalPath)) {
    return { ok: false, error: 'Rollback journal is missing.' }
  }
  const raw = readJsonFileSync(params.journalPath)
  const journal = parseJournal(raw, params.operationId)
  if (!journal) {
    return { ok: false, error: 'Rollback journal is invalid.' }
  }
  const pathError = validateJournalPaths(journal, params.allowedRoots, params.rollbackDirectory)
  if (pathError) {
    return { ok: false, error: pathError }
  }
  try {
    while (journal.ops.length > 0) {
      const op = journal.ops.at(-1)
      if (!op) {
        break
      }
      if (op.kind === 'place') {
        if (entryExists(op.target)) {
          rmSync(op.target, { recursive: true, force: true })
        }
      } else if (entryExists(op.rollbackPath)) {
        if (entryExists(op.target)) {
          rmSync(op.target, { recursive: true, force: true })
        }
        moveEntrySync(op.rollbackPath, op.target)
      }
      journal.ops.pop()
      writeJsonFileAtomicSync(params.journalPath, journal)
    }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}
