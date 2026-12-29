import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUTO_BACKUP_KEEP_COUNT,
  type AutoBackupAttempt,
  type AutoBackupEntry,
  type AutoBackupTrigger
} from '../../shared/backup-restore/auto-backup-contract'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { startAutoBackupScheduler } from './auto-backup-scheduler'
import { isAutoBackupDue, nextAutoBackupAt, normalizeAutoBackupTime } from './auto-backup-schedule'
import {
  autoBackupFileName,
  getAutoBackupStatus,
  listAutoBackupEntries,
  parseAutoBackupFileName,
  readAutoBackupLastSuccess,
  rotateAutoBackups,
  runAutoBackup,
  type AutoBackupRunResult
} from './auto-backup-service'
import { applyPendingBackupRestoreIfNeeded } from './backup-restore-apply'
import { getBackupRestorePaths, type BackupRestoreEnvironment } from './backup-restore-paths'
import { inspectBackupArchive, exportBackup, prepareBackupRestore } from './backup-restore-service'
import { beginBackupRestoreOperation, getBackupRestoreStatus } from './backup-restore-state'
import {
  FIXED_NOW,
  PROFILE_ID,
  cleanupTestRoots,
  createEnv,
  populateDestination,
  populateSource,
  queryRows,
  writeLegacyData
} from './backup-restore-test-archive'

afterEach(() => {
  vi.useRealTimers()
  cleanupTestRoots()
})

function localTime(
  year: number,
  month: number,
  day: number,
  hours: number,
  minutes: number,
  seconds = 0
): number {
  return new Date(year, month - 1, day, hours, minutes, seconds, 0).getTime()
}

function recordFakeAutoBackup(userDataPath: string, timestamp: number): AutoBackupEntry {
  const root = getBackupRestorePaths(userDataPath).autoBackupsRoot
  mkdirSync(root, { recursive: true })
  const backupPath = join(root, autoBackupFileName(timestamp))
  writeFileSync(backupPath, 'fake-auto-backup')
  return { backupPath, completedAt: timestamp, sizeBytes: 17 }
}

function schedulerEnvironment(source: ReturnType<typeof createEnv>): BackupRestoreEnvironment {
  return { ...source.env, now: () => Date.now() }
}

function createFakeStore(initial: Partial<GlobalSettings> = {}): {
  store: {
    getSettings: () => GlobalSettings
    onSettingsChanged: (
      listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    ) => () => void
  }
  update: (patch: Partial<GlobalSettings>) => void
} {
  let settings = {
    autoBackupEnabled: true,
    autoBackupTime: '03:00',
    ...initial
  } as GlobalSettings
  const listeners = new Set<(updates: Partial<GlobalSettings>, current: GlobalSettings) => void>()
  return {
    store: {
      getSettings: () => settings,
      onSettingsChanged: (listener) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      }
    },
    update: (patch) => {
      settings = { ...settings, ...patch } as GlobalSettings
      for (const listener of listeners) {
        listener(patch, settings)
      }
    }
  }
}

type AutoBackupRunner = (params: {
  environment: BackupRestoreEnvironment
  trigger: AutoBackupTrigger
}) => Promise<AutoBackupRunResult>

function createSchedulerHarness(
  options: {
    initialSettings?: Partial<GlobalSettings>
    runBackup?: AutoBackupRunner
  } = {}
): {
  store: ReturnType<typeof createFakeStore>
  triggers: string[]
  runBackup: ReturnType<typeof vi.fn<AutoBackupRunner>>
} {
  const store = createFakeStore(options.initialSettings)
  const triggers: string[] = []
  const runBackup = vi.fn<AutoBackupRunner>(async ({ environment, trigger }) => {
    triggers.push(trigger)
    if (options.runBackup) {
      return options.runBackup({ environment, trigger })
    }
    const entry = recordFakeAutoBackup(environment.userDataPath, environment.now())
    return { status: 'success', entry, removedBackupPaths: [] }
  })
  return { store, triggers, runBackup }
}

describe('auto backup schedule', () => {
  it('normalizes invalid backup times to the 03:00 default', () => {
    expect(normalizeAutoBackupTime('04:30')).toBe('04:30')
    expect(normalizeAutoBackupTime('23:59')).toBe('23:59')
    expect(normalizeAutoBackupTime('24:00')).toBe('03:00')
    expect(normalizeAutoBackupTime('3:00')).toBe('03:00')
    expect(normalizeAutoBackupTime(undefined)).toBe('03:00')
  })

  it('decides when a daily backup is due, including missed days and cross-midnight runs', () => {
    const time = '03:00'
    expect(isAutoBackupDue({ now: localTime(2026, 12, 23, 2, 59), time })).toBe(false)
    expect(isAutoBackupDue({ now: localTime(2026, 12, 23, 3, 0), time })).toBe(true)
    expect(
      isAutoBackupDue({
        now: localTime(2026, 12, 23, 10, 0),
        time,
        lastSuccessAt: localTime(2026, 12, 23, 3, 0, 10)
      })
    ).toBe(false)
    expect(
      isAutoBackupDue({
        now: localTime(2026, 12, 24, 0, 30),
        time,
        lastSuccessAt: localTime(2026, 12, 23, 23, 30)
      })
    ).toBe(false)
    expect(
      isAutoBackupDue({
        now: localTime(2026, 12, 23, 2, 59),
        time,
        lastSuccessAt: localTime(2026, 12, 22, 3, 0, 5)
      })
    ).toBe(false)
    expect(
      isAutoBackupDue({
        now: localTime(2026, 12, 23, 3, 0),
        time,
        lastSuccessAt: localTime(2026, 12, 22, 3, 0, 5)
      })
    ).toBe(true)
    expect(
      isAutoBackupDue({
        now: localTime(2026, 12, 23, 1, 0),
        time,
        lastSuccessAt: localTime(2026, 12, 21, 3, 0, 5)
      })
    ).toBe(true)
  })

  it('computes the next scheduled time strictly in the future', () => {
    const time = '03:00'
    expect(nextAutoBackupAt({ now: localTime(2026, 12, 23, 2, 0), time })).toBe(
      localTime(2026, 12, 23, 3, 0)
    )
    expect(nextAutoBackupAt({ now: localTime(2026, 12, 23, 3, 0), time })).toBe(
      localTime(2026, 12, 24, 3, 0)
    )
    expect(nextAutoBackupAt({ now: localTime(2026, 12, 23, 3, 0, 1), time })).toBe(
      localTime(2026, 12, 24, 3, 0)
    )
    expect(
      nextAutoBackupAt({
        now: localTime(2026, 12, 23, 2, 0),
        time,
        lastSuccessAt: localTime(2026, 12, 23, 3, 0, 5)
      })
    ).toBe(localTime(2026, 12, 24, 3, 0))
    expect(nextAutoBackupAt({ now: localTime(2026, 12, 23, 4, 0), time: '04:30' })).toBe(
      localTime(2026, 12, 23, 4, 30)
    )
  })
})

describe('auto backup files', () => {
  it('names files with a UTC timestamp and parses only automatic backups', () => {
    expect(autoBackupFileName(FIXED_NOW)).toBe('auto-backup-20261223-103000.orca-backup')
    expect(autoBackupFileName(FIXED_NOW, 'abcd1234')).toBe(
      'auto-backup-20261223-103000-abcd1234.orca-backup'
    )
    expect(parseAutoBackupFileName('auto-backup-20261223-103000.orca-backup')).toBe(FIXED_NOW)
    expect(parseAutoBackupFileName('auto-backup-20261223-103000-abcd1234.orca-backup')).toBe(
      FIXED_NOW
    )
    expect(parseAutoBackupFileName('manual-20261223-103000.orca-backup')).toBeNull()
    expect(parseAutoBackupFileName('auto-backup-20261223-103000.zip')).toBeNull()
    expect(parseAutoBackupFileName('notes.txt')).toBeNull()
  })

  it('rotates only automatic backups down to the two newest files', () => {
    const source = createEnv('auto-rotate-direct')
    const paths = getBackupRestorePaths(source.userDataPath)
    mkdirSync(paths.autoBackupsRoot, { recursive: true })
    const oldest = join(paths.autoBackupsRoot, 'auto-backup-20261220-030000.orca-backup')
    const older = join(paths.autoBackupsRoot, 'auto-backup-20261221-030000.orca-backup')
    const middle = join(paths.autoBackupsRoot, 'auto-backup-20261222-030000.orca-backup')
    const newest = join(paths.autoBackupsRoot, 'auto-backup-20261223-030000.orca-backup')
    const manual = join(paths.autoBackupsRoot, 'manual-export.orca-backup')
    for (const path of [oldest, older, middle, newest, manual]) {
      writeFileSync(path, 'backup')
    }

    const removed = rotateAutoBackups({ userDataPath: source.userDataPath })
    expect(AUTO_BACKUP_KEEP_COUNT).toBe(2)
    expect(removed.sort()).toEqual([oldest, older].sort())
    expect(existsSync(middle)).toBe(true)
    expect(existsSync(newest)).toBe(true)
    expect(existsSync(manual)).toBe(true)
    expect(listAutoBackupEntries(source.userDataPath).map((entry) => entry.backupPath)).toEqual([
      newest,
      middle
    ])
  })
})

describe('auto backup service', () => {
  it('exports a standard .orca-backup, rotates older automatic backups and leaves manual backups alone', async () => {
    const source = createEnv('auto-rotate')
    const { writer } = populateSource(source)
    const paths = getBackupRestorePaths(source.userDataPath)
    mkdirSync(paths.autoBackupsRoot, { recursive: true })
    mkdirSync(paths.preRestoreBackupsRoot, { recursive: true })
    const oldest = join(paths.autoBackupsRoot, 'auto-backup-20261221-030000.orca-backup')
    const older = join(paths.autoBackupsRoot, 'auto-backup-20261222-030000.orca-backup')
    writeFileSync(oldest, 'old-auto')
    writeFileSync(older, 'older-auto')
    const unrelated = join(paths.autoBackupsRoot, 'manual-in-auto-dir.orca-backup')
    writeFileSync(unrelated, 'manual')
    const preRestore = join(
      paths.preRestoreBackupsRoot,
      'pre-restore-20261220-030000-aaaaaaaa.orca-backup'
    )
    writeFileSync(preRestore, 'safety')
    const manualPath = join(source.root, 'manual.orca-backup')

    try {
      await exportBackup({ ...source.env, backupPath: manualPath })
      const manualStatus = getBackupRestoreStatus({ userDataPath: source.userDataPath })

      const first = await runAutoBackup({ environment: source.env, trigger: 'scheduled' })
      expect(first.status).toBe('success')
      if (first.status !== 'success') {
        throw new Error('expected automatic backup success')
      }
      expect(first.entry.backupPath).toBe(
        join(paths.autoBackupsRoot, 'auto-backup-20261223-103000.orca-backup')
      )
      expect(first.removedBackupPaths).toEqual([oldest])
      expect(existsSync(oldest)).toBe(false)
      expect(existsSync(older)).toBe(true)
      expect(existsSync(first.entry.backupPath)).toBe(true)
      expect(existsSync(unrelated)).toBe(true)
      expect(existsSync(preRestore)).toBe(true)
      expect(existsSync(manualPath)).toBe(true)
      expect(getBackupRestoreStatus({ userDataPath: source.userDataPath })).toEqual(manualStatus)

      const status = getAutoBackupStatus({
        userDataPath: source.userDataPath,
        settings: { autoBackupEnabled: true, autoBackupTime: '03:00' },
        now: FIXED_NOW + 1000
      })
      expect(status).toMatchObject({
        enabled: true,
        time: '03:00',
        keepCount: 2,
        running: false,
        lastAttempt: {
          status: 'success',
          trigger: 'scheduled',
          backupPath: first.entry.backupPath,
          sizeBytes: first.entry.sizeBytes
        },
        lastSuccess: {
          backupPath: first.entry.backupPath,
          completedAt: FIXED_NOW
        }
      })
      expect(status.backups.map((entry) => entry.backupPath)).toEqual([
        first.entry.backupPath,
        older
      ])
      expect(status.nextScheduledAt).toBeGreaterThan(FIXED_NOW)

      const nextDay = { ...source.env, now: () => FIXED_NOW + 24 * 60 * 60 * 1000 }
      const second = await runAutoBackup({ environment: nextDay, trigger: 'scheduled' })
      expect(second.status).toBe('success')
      if (second.status !== 'success') {
        throw new Error('expected second automatic backup success')
      }
      expect(second.entry.backupPath).toBe(
        join(paths.autoBackupsRoot, 'auto-backup-20261224-103000.orca-backup')
      )
      expect(second.removedBackupPaths).toEqual([older])
      expect(existsSync(older)).toBe(false)
      expect(existsSync(first.entry.backupPath)).toBe(true)
      expect(existsSync(second.entry.backupPath)).toBe(true)
      expect(existsSync(manualPath)).toBe(true)
      expect(existsSync(preRestore)).toBe(true)
      expect(listAutoBackupEntries(source.userDataPath)).toHaveLength(2)
    } finally {
      writer.close()
    }
  })

  it('produces an archive that the existing inspect and restore flow accepts', async () => {
    const source = createEnv('auto-restore-source')
    const { writer } = populateSource(source)
    const result = await runAutoBackup({ environment: source.env, trigger: 'manual' })
    writer.close()
    expect(result.status).toBe('success')
    if (result.status !== 'success') {
      throw new Error('expected automatic backup success')
    }
    const backupPath = result.entry.backupPath

    const inspected = await inspectBackupArchive({ backupPath })
    expect(inspected.summary.fileCount).toBeGreaterThan(0)
    expect(inspected.summary.stats.chatSessions).toBe(2)

    const dest = createEnv('auto-restore-dest')
    populateDestination(dest)
    const prepared = await prepareBackupRestore({ ...dest.env, backupPath })
    expect(prepared.status).toBe('prepared')
    expect(existsSync(prepared.safetyBackupPath)).toBe(true)
    const outcome = applyPendingBackupRestoreIfNeeded({
      userDataPath: dest.userDataPath,
      botsRootPath: dest.botsRootPath,
      now: () => FIXED_NOW
    })
    expect(outcome?.status).toBe('applied')
    expect(queryRows(join(dest.userDataPath, 'orchestration.db'), 'runs')).toEqual([
      'run-current',
      'run-wal',
      'run-wal-2'
    ])
    expect(
      queryRows(join(dest.userDataPath, 'agent-session-domain.db'), 'agent_session_records')
    ).toEqual(['chat-1', 'chat-2', 'current-chat'])
  })

  it('keeps older backups and records the error when an automatic export fails', async () => {
    const source = createEnv('auto-failure')
    const { writer } = populateSource(source)
    writer.close()
    const first = await runAutoBackup({ environment: source.env, trigger: 'scheduled' })
    expect(first.status).toBe('success')
    if (first.status !== 'success') {
      throw new Error('expected initial automatic backup success')
    }
    const keptBackupPath = first.entry.backupPath

    writeFileSync(join(source.userDataPath, 'orchestration.db'), 'not a sqlite database')
    rmSync(join(source.userDataPath, 'orchestration.db-wal'), { force: true })
    rmSync(join(source.userDataPath, 'orchestration.db-shm'), { force: true })

    const nextDay = { ...source.env, now: () => FIXED_NOW + 24 * 60 * 60 * 1000 }
    const failed = await runAutoBackup({ environment: nextDay, trigger: 'scheduled' })
    expect(failed.status).toBe('failed')
    if (failed.status !== 'failed') {
      throw new Error('expected automatic backup failure')
    }
    expect(failed.error.length).toBeGreaterThan(0)
    expect(existsSync(keptBackupPath)).toBe(true)
    expect(
      existsSync(
        join(
          getBackupRestorePaths(source.userDataPath).autoBackupsRoot,
          'auto-backup-20261224-103000.orca-backup'
        )
      )
    ).toBe(false)
    expect(listAutoBackupEntries(source.userDataPath).map((entry) => entry.backupPath)).toEqual([
      keptBackupPath
    ])

    const status = getAutoBackupStatus({
      userDataPath: source.userDataPath,
      settings: { autoBackupEnabled: true, autoBackupTime: '03:00' },
      now: FIXED_NOW + 24 * 60 * 60 * 1000
    })
    expect(status.lastAttempt).toMatchObject({
      status: 'failed',
      trigger: 'scheduled',
      error: failed.error
    } satisfies Partial<AutoBackupAttempt>)
    expect(status.lastSuccess).toMatchObject({
      backupPath: keptBackupPath,
      completedAt: FIXED_NOW
    })
    expect(readAutoBackupLastSuccess(source.userDataPath)?.backupPath).toBe(keptBackupPath)

    const readmePath = join(getBackupRestorePaths(source.userDataPath).workRoot)
    if (existsSync(readmePath)) {
      expect(readdirSync(readmePath)).toEqual([])
    }
  })

  it('skips a concurrent automatic backup without touching existing files', async () => {
    const source = createEnv('auto-concurrent')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'dark' },
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const first = runAutoBackup({ environment: source.env, trigger: 'manual' })
    const second = await runAutoBackup({ environment: source.env, trigger: 'scheduled' })
    expect(second).toEqual({ status: 'skipped' })
    const firstResult = await first
    expect(firstResult.status).toBe('success')
    expect(listAutoBackupEntries(source.userDataPath)).toHaveLength(1)
  })

  it('skips while another backup or restore operation holds the lock', async () => {
    const source = createEnv('auto-busy')
    writeLegacyData(source.userDataPath, PROFILE_ID, {
      settings: { theme: 'dark' },
      bots: [],
      projects: [],
      worktreeMeta: []
    })
    const release = beginBackupRestoreOperation('restore')
    try {
      const result = await runAutoBackup({ environment: source.env, trigger: 'manual' })
      expect(result).toEqual({ status: 'skipped' })
      expect(listAutoBackupEntries(source.userDataPath)).toEqual([])
      const status = getAutoBackupStatus({
        userDataPath: source.userDataPath,
        settings: { autoBackupEnabled: true, autoBackupTime: '03:00' },
        now: FIXED_NOW
      })
      expect(status.lastAttempt).toBeUndefined()
    } finally {
      release()
    }
    const afterRelease = await runAutoBackup({ environment: source.env, trigger: 'manual' })
    expect(afterRelease.status).toBe('success')
  })

  it('reports disabled settings without a next scheduled time', () => {
    const source = createEnv('auto-status-disabled')
    const status = getAutoBackupStatus({
      userDataPath: source.userDataPath,
      settings: { autoBackupEnabled: false, autoBackupTime: 'not-a-time' },
      now: FIXED_NOW
    })
    expect(status).toMatchObject({ enabled: false, time: '03:00', keepCount: 2 })
    expect(status.nextScheduledAt).toBeUndefined()
  })
})

describe('auto backup scheduler', () => {
  it('runs a catch-up backup shortly after startup when the scheduled time was missed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0))
    const source = createEnv('sched-startup')
    const harness = createSchedulerHarness()
    const scheduler = startAutoBackupScheduler({
      store: harness.store.store,
      userDataPath: source.userDataPath,
      environment: () => schedulerEnvironment(source),
      runBackup: harness.runBackup
    })

    await vi.advanceTimersByTimeAsync(1999)
    expect(harness.triggers).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(harness.triggers).toEqual(['startup'])
    expect(listAutoBackupEntries(source.userDataPath)).toHaveLength(1)
    scheduler.stop()
  })

  it('waits for the daily time and runs again on the next day', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 2, 0, 0))
    const source = createEnv('sched-daily')
    recordFakeAutoBackup(source.userDataPath, localTime(2026, 12, 22, 3, 0, 5))
    const harness = createSchedulerHarness()
    const scheduler = startAutoBackupScheduler({
      store: harness.store.store,
      userDataPath: source.userDataPath,
      environment: () => schedulerEnvironment(source),
      runBackup: harness.runBackup,
      startupDelayMs: 0
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(harness.triggers).toEqual([])
    expect(harness.runBackup).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled'])
    expect(harness.runBackup).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(23 * 60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled'])
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled', 'scheduled'])
    expect(harness.runBackup).toHaveBeenCalledTimes(2)
    scheduler.stop()
  })

  it('reacts to settings changes, runs immediately when enabled and stops when disabled', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0))
    const source = createEnv('sched-settings')
    const harness = createSchedulerHarness({
      initialSettings: { autoBackupEnabled: false }
    })
    const scheduler = startAutoBackupScheduler({
      store: harness.store.store,
      userDataPath: source.userDataPath,
      environment: () => schedulerEnvironment(source),
      runBackup: harness.runBackup,
      startupDelayMs: 0
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(harness.triggers).toEqual([])

    harness.store.update({ autoBackupEnabled: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.triggers).toEqual(['scheduled'])

    harness.store.update({ autoBackupTime: '05:00' })
    await vi.advanceTimersByTimeAsync(18 * 60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled'])
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled', 'scheduled'])

    harness.store.update({ autoBackupEnabled: false })
    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000)
    expect(harness.triggers).toEqual(['scheduled', 'scheduled'])
    scheduler.stop()
  })

  it('catches up on resume after the app was asleep past the scheduled time', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0))
    const source = createEnv('sched-resume')
    recordFakeAutoBackup(source.userDataPath, localTime(2026, 12, 23, 3, 0, 5))
    const harness = createSchedulerHarness()
    let resumeListener: (() => void) | undefined
    const scheduler = startAutoBackupScheduler({
      store: harness.store.store,
      userDataPath: source.userDataPath,
      environment: () => schedulerEnvironment(source),
      runBackup: harness.runBackup,
      onResume: (listener) => {
        resumeListener = listener
        return () => {
          resumeListener = undefined
        }
      },
      startupDelayMs: 0
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(harness.triggers).toEqual([])

    vi.setSystemTime(new Date(2026, 11, 24, 4, 0, 0))
    resumeListener?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(harness.triggers).toEqual(['resume'])
    scheduler.stop()
    expect(resumeListener).toBeUndefined()
  })

  it('retries after a busy result and cleans up when stopped', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 23, 10, 0, 0))
    const source = createEnv('sched-busy')
    let attempts = 0
    const harness = createSchedulerHarness({
      runBackup: async ({ environment }) => {
        attempts += 1
        if (attempts === 1) {
          return { status: 'skipped' }
        }
        const entry = recordFakeAutoBackup(environment.userDataPath, environment.now())
        return { status: 'success', entry, removedBackupPaths: [] }
      }
    })
    let cleanup: (() => void) | undefined
    const scheduler = startAutoBackupScheduler({
      store: harness.store.store,
      userDataPath: source.userDataPath,
      environment: () => schedulerEnvironment(source),
      runBackup: harness.runBackup,
      registerCleanup: (stop) => {
        cleanup = stop
      },
      startupDelayMs: 0,
      busyRetryDelayMs: 5000
    })

    await vi.advanceTimersByTimeAsync(0)
    expect(harness.runBackup).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5000)
    expect(harness.runBackup).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    expect(harness.runBackup).toHaveBeenCalledTimes(2)

    scheduler.stop()
    cleanup?.()
    harness.store.update({ autoBackupTime: '11:00' })
    await scheduler.checkNow()
    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000)
    expect(harness.runBackup).toHaveBeenCalledTimes(2)
  })
})
