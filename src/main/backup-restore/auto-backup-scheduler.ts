import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { resolveHostOwnedSetting } from '../../shared/settings/host-owned-settings'
import { isAutoBackupDue, nextAutoBackupAt, normalizeAutoBackupTime } from './auto-backup-schedule'
import { readAutoBackupLastSuccess, type AutoBackupRunResult } from './auto-backup-service'
import {
  resolveBackupRestoreEnvironment,
  type BackupRestoreEnvironment
} from './backup-restore-paths'
import type { AutoBackupTrigger } from '../../shared/backup-restore/auto-backup-contract'

const DEFAULT_STARTUP_DELAY_MS = 2_000
// Re-evaluate at most hourly so sleep/awake and clock changes catch up without an interval.
const MAX_TIMER_DELAY_MS = 60 * 60 * 1000
const BUSY_RETRY_DELAY_MS = 60 * 1000

type SchedulerSettings = { autoBackupEnabled?: unknown; autoBackupTime?: unknown }

export type AutoBackupSchedulerOptions = {
  store: {
    getSettings: () => SchedulerSettings
    onSettingsChanged: (
      listener: (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
    ) => () => void
  }
  userDataPath: string
  now?: () => number
  environment?: () => BackupRestoreEnvironment
  runBackup?: (params: {
    environment: BackupRestoreEnvironment
    trigger: AutoBackupTrigger
  }) => Promise<AutoBackupRunResult>
  onResume?: (listener: () => void) => () => void
  registerCleanup?: (cleanup: () => void) => void
  startupDelayMs?: number
  maxTimerDelayMs?: number
  busyRetryDelayMs?: number
}

export type AutoBackupScheduler = {
  stop: () => void
  checkNow: () => Promise<void>
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const unref = Reflect.get(timer, 'unref')
    if (typeof unref === 'function') {
      unref.call(timer)
    }
  }
}

export function startAutoBackupScheduler(options: AutoBackupSchedulerOptions): AutoBackupScheduler {
  const now = options.now ?? (() => Date.now())
  const startupDelayMs = options.startupDelayMs ?? DEFAULT_STARTUP_DELAY_MS
  const maxTimerDelayMs = options.maxTimerDelayMs ?? MAX_TIMER_DELAY_MS
  const busyRetryDelayMs = options.busyRetryDelayMs ?? BUSY_RETRY_DELAY_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let startupTimer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let running: Promise<void> | null = null

  const readEnvironment = (): BackupRestoreEnvironment =>
    options.environment?.() ?? resolveBackupRestoreEnvironment(options.userDataPath)

  const readSettings = (): { enabled: boolean; time: string } => {
    const settings = options.store.getSettings()
    const hostSettings: Readonly<Record<string, unknown>> = {
      autoBackupEnabled: settings.autoBackupEnabled,
      autoBackupTime: settings.autoBackupTime
    }
    return {
      enabled: resolveHostOwnedSetting(hostSettings, 'autoBackupEnabled'),
      time: normalizeAutoBackupTime(resolveHostOwnedSetting(hostSettings, 'autoBackupTime'))
    }
  }

  const lastSuccessAt = (): number | undefined =>
    readAutoBackupLastSuccess(options.userDataPath)?.completedAt

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clearStartupTimer = (): void => {
    if (startupTimer) {
      clearTimeout(startupTimer)
      startupTimer = null
    }
  }

  const armTimer = (delayMs: number): void => {
    clearTimer()
    if (stopped) {
      return
    }
    const bounded = Math.max(0, Math.min(Math.floor(delayMs), maxTimerDelayMs))
    timer = setTimeout(() => {
      timer = null
      void tick('scheduled')
    }, bounded)
    unrefTimer(timer)
  }

  const scheduleNext = (): void => {
    clearTimer()
    if (stopped) {
      return
    }
    const { enabled, time } = readSettings()
    if (!enabled) {
      return
    }
    const at = now()
    const nextAt = nextAutoBackupAt({ now: at, time, lastSuccessAt: lastSuccessAt() })
    armTimer(nextAt - at)
  }

  const performTick = async (trigger: AutoBackupTrigger): Promise<void> => {
    const at = now()
    const { enabled, time } = readSettings()
    if (!enabled) {
      clearTimer()
      return
    }
    if (!isAutoBackupDue({ now: at, time, lastSuccessAt: lastSuccessAt() })) {
      scheduleNext()
      return
    }
    const runBackup = options.runBackup
    if (!runBackup) {
      scheduleNext()
      return
    }
    const result = await runBackup({ environment: readEnvironment(), trigger })
    if (stopped) {
      return
    }
    if (result.status === 'skipped') {
      armTimer(busyRetryDelayMs)
      return
    }
    scheduleNext()
  }

  const tick = (trigger: AutoBackupTrigger): Promise<void> => {
    if (stopped) {
      return Promise.resolve()
    }
    clearStartupTimer()
    clearTimer()
    if (running) {
      return running
    }
    const task = performTick(trigger)
      .catch(() => {
        if (!stopped) {
          scheduleNext()
        }
      })
      .finally(() => {
        running = null
      })
    running = task
    return task
  }

  const checkNow = (): Promise<void> => tick('scheduled')

  const unsubscribeSettings = options.store.onSettingsChanged((updates) => {
    if (!('autoBackupEnabled' in updates) && !('autoBackupTime' in updates)) {
      return
    }
    clearTimer()
    if (!readSettings().enabled) {
      return
    }
    void tick('scheduled')
  })

  const unsubscribeResume = options.onResume?.(() => {
    if (!stopped) {
      void tick('resume')
    }
  })

  if (startupDelayMs <= 0) {
    void tick('startup')
  } else {
    startupTimer = setTimeout(() => {
      startupTimer = null
      if (!stopped) {
        void tick('startup')
      }
    }, startupDelayMs)
    unrefTimer(startupTimer)
  }

  const stop = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    clearStartupTimer()
    clearTimer()
    unsubscribeSettings()
    unsubscribeResume?.()
  }

  options.registerCleanup?.(stop)

  return { stop, checkNow }
}
