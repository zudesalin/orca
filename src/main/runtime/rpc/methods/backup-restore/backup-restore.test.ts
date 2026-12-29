import { existsSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutoBackupStatus } from '../../../../../shared/backup-restore/auto-backup-contract'
import type { BackupInspectResult } from '../../../../../shared/backup-restore/backup-restore-contract'
import type * as ProfileStoragePaths from '../../../../orca-profiles/profile-storage-paths'
import { BackupRestoreError } from '../../../../backup-restore/backup-restore-errors'
import type { BackupRestoreEnvironment } from '../../../../backup-restore/backup-restore-paths'
import { beginBackupRestoreOperation } from '../../../../backup-restore/backup-restore-state'
import {
  PROFILE_ID,
  FIXED_NOW,
  cleanupTestRoots,
  createEnv,
  writeLegacyData
} from '../../../../backup-restore/backup-restore-test-archive'

let testEnvironment: BackupRestoreEnvironment

vi.mock('../../../../backup-restore/backup-restore-dialogs', () => ({
  backupEnvironment: () => testEnvironment,
  chooseBackupPath: async () => null,
  chooseExportPath: async () => null,
  ensureBackupExtension: (filePath: string) => filePath
}))

vi.mock('../../../../orca-profiles/profile-storage-paths', async (importOriginal) => {
  const actual = await importOriginal<typeof ProfileStoragePaths>()
  return {
    ...actual,
    getProfileUserDataPath: () => testEnvironment.userDataPath
  }
})

import { BACKUP_RESTORE_METHODS } from './backup-restore'

type AnyMethod = (typeof BACKUP_RESTORE_METHODS)[number]

const methods = new Map<string, AnyMethod>(
  BACKUP_RESTORE_METHODS.map((method) => [method.name, method])
)

function requireMethod(name: string): AnyMethod {
  const method = methods.get(name)
  if (!method) {
    throw new Error(`Missing RPC method ${name}`)
  }
  return method
}

function makeContext(settings: Record<string, unknown>): never {
  return {
    runtime: {
      parts: {
        host: {
          requireStore: () => ({ getSettings: () => settings })
        }
      }
    }
  } as never
}

function callMethod(name: string, context: never, params?: unknown): Promise<unknown> {
  const method = requireMethod(name)
  const handler = method.handler as (p: never, c: never) => Promise<unknown>
  return handler((params ?? undefined) as never, context)
}

beforeEach(() => {
  const source = createEnv('rpc-auto-backup')
  writeLegacyData(source.userDataPath, PROFILE_ID, {
    settings: { theme: 'dark' },
    bots: [],
    projects: [],
    worktreeMeta: []
  })
  testEnvironment = source.env
})

afterEach(cleanupTestRoots)

describe('backup restore auto backup RPC methods', () => {
  it('exposes automatic backup methods alongside the existing backup restore methods', () => {
    expect(Array.from(methods.keys())).toEqual([
      'backupRestore.status',
      'backupRestore.export',
      'backupRestore.inspect',
      'backupRestore.restore',
      'backupRestore.missingPaths',
      'backupRestore.relocatePath',
      'backupRestore.autoBackupStatus',
      'backupRestore.runAutoBackup'
    ])
    expect(requireMethod('backupRestore.autoBackupStatus')).toMatchObject({
      permission: 'workspace',
      share: 'not-shared',
      callers: { phone: 'refused', teammate: 'refused' },
      params: null
    })
    expect(requireMethod('backupRestore.runAutoBackup')).toMatchObject({
      permission: 'settings-write',
      share: 'not-shared',
      callers: { phone: 'refused', teammate: 'refused' },
      params: null
    })
  })

  it('returns automatic backup status and honors the saved settings', async () => {
    const enabled = (await callMethod(
      'backupRestore.autoBackupStatus',
      makeContext({ autoBackupEnabled: true, autoBackupTime: '04:30' })
    )) as AutoBackupStatus
    expect(enabled).toMatchObject({
      enabled: true,
      time: '04:30',
      keepCount: 2,
      running: false,
      backups: []
    })
    expect(typeof enabled.nextScheduledAt).toBe('number')

    const disabled = (await callMethod(
      'backupRestore.autoBackupStatus',
      makeContext({ autoBackupEnabled: false, autoBackupTime: '04:30' })
    )) as AutoBackupStatus
    expect(disabled).toMatchObject({ enabled: false, time: '04:30', keepCount: 2 })
    expect(disabled.nextScheduledAt).toBeUndefined()
  })

  it('runs an automatic backup on demand and exposes it to the existing inspect flow', async () => {
    const context = makeContext({ autoBackupEnabled: true, autoBackupTime: '03:00' })
    const status = (await callMethod('backupRestore.runAutoBackup', context)) as AutoBackupStatus
    expect(status.backups).toHaveLength(1)
    expect(status.backups[0].backupPath).toContain('auto-backups')
    expect(status.lastAttempt).toMatchObject({ status: 'success', trigger: 'manual' })
    expect(existsSync(status.backups[0].backupPath)).toBe(true)

    const inspected = (await callMethod('backupRestore.inspect', context, {
      path: status.backups[0].backupPath
    })) as BackupInspectResult
    expect(inspected.canceled).toBe(false)
    if (inspected.canceled) {
      throw new Error('expected inspection to succeed')
    }
    expect(inspected.summary.fileCount).toBeGreaterThan(0)
    expect(status.lastAttempt?.completedAt).toBe(FIXED_NOW)
  })

  it('rejects a manual automatic backup while another operation is running', async () => {
    const context = makeContext({ autoBackupEnabled: true, autoBackupTime: '03:00' })
    const release = beginBackupRestoreOperation('export')
    try {
      await expect(callMethod('backupRestore.runAutoBackup', context)).rejects.toSatisfy(
        (error: unknown) => error instanceof BackupRestoreError && error.code === 'busy'
      )
    } finally {
      release()
    }
  })
})
