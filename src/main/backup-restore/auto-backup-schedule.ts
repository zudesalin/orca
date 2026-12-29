import {
  DEFAULT_AUTO_BACKUP_TIME,
  isValidAutoBackupTime
} from '../../shared/backup-restore/auto-backup-contract'

type AutoBackupClockTime = {
  hours: number
  minutes: number
}

export function normalizeAutoBackupTime(value: unknown): string {
  return isValidAutoBackupTime(value) ? value : DEFAULT_AUTO_BACKUP_TIME
}

function parseAutoBackupTime(value: unknown): AutoBackupClockTime {
  const normalized = normalizeAutoBackupTime(value)
  const [hours, minutes] = normalized.split(':').map(Number)
  return { hours, minutes }
}

function localScheduledAt(now: number, time: unknown, dayOffset = 0): number {
  const { hours, minutes } = parseAutoBackupTime(time)
  const date = new Date(now)
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + dayOffset,
    hours,
    minutes,
    0,
    0
  ).getTime()
}

function isSameLocalDay(a: number, b: number): boolean {
  const left = new Date(a)
  const right = new Date(b)
  return (
    left.getFullYear() === right.getFullYear() &&
    left.getMonth() === right.getMonth() &&
    left.getDate() === right.getDate()
  )
}

/** Whether today's (or, before today's time, yesterday's) scheduled backup is still owed. */
export function isAutoBackupDue(args: {
  now: number
  time?: string | null
  lastSuccessAt?: number | null
}): boolean {
  const { now, time, lastSuccessAt } = args
  const todayAt = localScheduledAt(now, time, 0)
  if (lastSuccessAt != null && Number.isFinite(lastSuccessAt)) {
    if (isSameLocalDay(lastSuccessAt, now)) {
      return false
    }
    if (now >= todayAt) {
      return lastSuccessAt < todayAt
    }
    const yesterdayAt = localScheduledAt(now, time, -1)
    return lastSuccessAt < yesterdayAt
  }
  return now >= todayAt
}

/** Next occurrence strictly after `now`, skipping a day already backed up. */
export function nextAutoBackupAt(args: {
  now: number
  time?: string | null
  lastSuccessAt?: number | null
}): number {
  const { now, time, lastSuccessAt } = args
  let candidate = localScheduledAt(now, time, 0)
  if (candidate <= now) {
    candidate = localScheduledAt(now, time, 1)
  }
  if (lastSuccessAt != null && Number.isFinite(lastSuccessAt)) {
    for (let step = 0; step < 8 && isSameLocalDay(candidate, lastSuccessAt); step += 1) {
      candidate = localScheduledAt(candidate, time, 1)
    }
  }
  return candidate
}
