import { cpSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { relativePathInsideRoot } from '../../shared/file-access/cross-platform-path'
import { errorCode } from './backup-restore-value'

export function entryExists(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

export function isDirectoryEntry(path: string): boolean {
  try {
    return lstatSync(path).isDirectory()
  } catch {
    return false
  }
}

export function listDirectoryNames(directory: string): string[] {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

export function moveEntrySync(source: string, target: string): void {
  mkdirSync(dirname(target), { recursive: true })
  try {
    renameSync(source, target)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EXDEV') {
      cpSync(source, target, { recursive: true, preserveTimestamps: true })
      rmSync(source, { recursive: true, force: true })
      return
    }
    if (code === 'EEXIST' || code === 'EPERM' || code === 'EBUSY' || code === 'ENOTEMPTY') {
      rmSync(target, { recursive: true, force: true })
      renameSync(source, target)
      return
    }
    throw error
  }
}

export function safeRollbackName(target: string): string {
  return basename(target).replace(/[^A-Za-z0-9._-]/gu, '_')
}

export function isWithinRoot(root: string, target: string): boolean {
  const relative = relativePathInsideRoot(root, target)
  return relative !== null && relative !== ''
}
