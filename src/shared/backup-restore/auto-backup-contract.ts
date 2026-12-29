import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const AUTO_BACKUP_KEEP_COUNT = 2
export const DEFAULT_AUTO_BACKUP_ENABLED = true
export const DEFAULT_AUTO_BACKUP_TIME = '03:00'
export const AUTO_BACKUP_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/u

export function isValidAutoBackupTime(value: unknown): value is string {
  return typeof value === 'string' && AUTO_BACKUP_TIME_PATTERN.test(value)
}

export type AutoBackupEntry = {
  backupPath: string
  completedAt: number
  sizeBytes: number
}

export type AutoBackupTrigger = 'scheduled' | 'startup' | 'resume' | 'manual'

export type AutoBackupAttempt = {
  startedAt: number
  completedAt: number
  status: 'success' | 'failed'
  trigger: AutoBackupTrigger
  backupPath?: string
  sizeBytes?: number
  error?: string
}

export type AutoBackupStatus = {
  enabled: boolean
  time: string
  keepCount: number
  running: boolean
  nextScheduledAt?: number
  lastAttempt?: AutoBackupAttempt
  lastSuccess?: AutoBackupEntry
  backups: AutoBackupEntry[]
}

const AutoBackupEntrySchema = lazyZodSchema(() =>
  z.object({
    backupPath: z.string().min(1).max(4096),
    completedAt: z.number(),
    sizeBytes: z.number().int().nonnegative()
  })
)

const AutoBackupAttemptSchema = lazyZodSchema(() =>
  z.object({
    startedAt: z.number(),
    completedAt: z.number(),
    status: z.enum(['success', 'failed']),
    trigger: z.enum(['scheduled', 'startup', 'resume', 'manual']),
    backupPath: z.string().max(4096).optional(),
    sizeBytes: z.number().int().nonnegative().optional(),
    error: z.string().max(2000).optional()
  })
)

export const AutoBackupPersistedStateSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    lastAttempt: AutoBackupAttemptSchema.optional(),
    lastSuccess: AutoBackupEntrySchema.optional()
  })
)
