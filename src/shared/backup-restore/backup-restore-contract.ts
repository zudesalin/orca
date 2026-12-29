import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

export const BACKUP_FORMAT = 'orca-backup'
export const BACKUP_FORMAT_VERSION = 1
export const BACKUP_FILE_EXTENSION = '.orca-backup'
export const BACKUP_MANIFEST_ENTRY = 'manifest.json'
export const BACKUP_PAYLOAD_PREFIX = 'payload/'
export const BACKUP_MAX_ENTRIES = 50_000
export const BACKUP_MAX_TOTAL_BYTES = 64 * 1024 ** 3
export const BACKUP_MAX_FILE_BYTES = 8 * 1024 ** 3
export const BACKUP_MAX_MANIFEST_BYTES = 16 * 1024 ** 2
export const BACKUP_KEEP_PRE_RESTORE_BACKUPS = 5

export const BACKUP_FILE_KINDS = ['sqlite', 'json', 'markdown', 'text', 'image', 'binary'] as const
export type BackupFileKind = (typeof BACKUP_FILE_KINDS)[number]

export type BackupPlatform = string

export type BackupStats = {
  bots: number
  projects: number
  worktrees: number
  botItems: number
  chatSessions: number
  runs: number
}

export type BackupExcludedNotice = {
  credentials: string[]
  runtime: string[]
}

export type BackupFileEntry = {
  path: string
  size: number
  sha256: string
  kind: BackupFileKind
}

export type BackupManifest = {
  format: typeof BACKUP_FORMAT
  formatVersion: number
  appVersion: string
  schemaVersion: number
  profileStateSchemaVersion: number
  createdAt: string
  sourcePlatform: BackupPlatform
  sourcePlatformLabel: string
  sourceProfileId?: string
  sourceProfileName?: string
  stats: BackupStats
  files: BackupFileEntry[]
  redactedSecrets: string[]
  excluded: BackupExcludedNotice
  notes?: string[]
}

export type BackupSummary = {
  backupPath: string
  createdAt: string
  appVersion: string
  schemaVersion: number
  profileStateSchemaVersion: number
  sourcePlatform: BackupPlatform
  sourcePlatformLabel: string
  sourceProfileId?: string
  sourceProfileName?: string
  fileCount: number
  totalBytes: number
  stats: BackupStats
  redactedSecrets: string[]
  excluded: BackupExcludedNotice
}

export type BackupExportRecord = {
  backupPath: string
  completedAt: number
  sizeBytes: number
  fileCount: number
}

export type BackupRestoreResultStatus = 'applied' | 'rolled-back' | 'rollback-failed'

export type BackupRestoreResultRecord = {
  status: BackupRestoreResultStatus
  completedAt: number
  backupPath: string
  safetyBackupPath?: string
  summary?: BackupSummary
  error?: string
  signInRequired?: boolean
}

export type BackupPendingRestorePhase = 'prepared' | 'applying' | 'applied'

export type BackupPendingRestore = {
  schemaVersion: 1
  operationId: string
  phase: BackupPendingRestorePhase
  preparedAt: number
  backupPath: string
  safetyBackupPath: string
  destinationProfileId: string
  summary: BackupSummary
}

export type BackupRestoreStatus = {
  busy: boolean
  activeOperation: 'export' | 'restore' | null
  lastExport?: BackupExportRecord
  lastRestore?: BackupRestoreResultRecord
  pendingRestore?: {
    backupPath: string
    preparedAt: number
    safetyBackupPath: string
    summary: BackupSummary
  }
}

export type BackupExportResult =
  | { canceled: true }
  | {
      canceled: false
      backupPath: string
      summary: BackupSummary
      sizeBytes: number
    }

export type BackupInspectResult =
  | { canceled: true }
  | {
      canceled: false
      backupPath: string
      summary: BackupSummary
    }

export type BackupRestorePrepareResult = {
  status: 'prepared'
  restartRequired: true
  backupPath: string
  safetyBackupPath: string
  summary: BackupSummary
}

export type BackupRestoreApplyOutcome =
  | {
      status: 'applied'
      backupPath: string
      safetyBackupPath: string
      summary: BackupSummary
      signInRequired: true
    }
  | {
      status: 'rolled-back' | 'rollback-failed'
      backupPath: string
      safetyBackupPath: string
      error: string
    }
  | { status: 'cleanup' }

export type BackupRestoreErrorCode =
  | 'invalid-backup-path'
  | 'not-found'
  | 'not-a-zip'
  | 'corrupt-archive'
  | 'missing-manifest'
  | 'invalid-manifest'
  | 'format-too-new'
  | 'schema-too-new'
  | 'unsafe-path'
  | 'disallowed-entry'
  | 'manifest-mismatch'
  | 'size-mismatch'
  | 'checksum-mismatch'
  | 'corrupt-database'
  | 'profile-state-invalid'
  | 'backup-failed'
  | 'safety-backup-failed'
  | 'restore-failed'
  | 'busy'
  | 'restore-already-pending'

const sha256Schema = lazyZodSchema(() => z.string().regex(/^[0-9a-f]{64}$/u))

const backupFileEntrySchema = lazyZodSchema(() =>
  z.object({
    path: z.string().min(1).max(1024),
    size: z.number().int().nonnegative(),
    sha256: sha256Schema,
    kind: z.enum(BACKUP_FILE_KINDS)
  })
)

const backupStatsSchema = lazyZodSchema(() =>
  z.object({
    bots: z.number().int().nonnegative(),
    projects: z.number().int().nonnegative(),
    worktrees: z.number().int().nonnegative(),
    botItems: z.number().int().nonnegative(),
    chatSessions: z.number().int().nonnegative(),
    runs: z.number().int().nonnegative()
  })
)

const excludedNoticeSchema = lazyZodSchema(() =>
  z.object({
    credentials: z.array(z.string().min(1).max(300)).max(64),
    runtime: z.array(z.string().min(1).max(300)).max(64)
  })
)

export const BackupManifestSchema = lazyZodSchema(() =>
  z.object({
    format: z.literal(BACKUP_FORMAT),
    formatVersion: z.number().int().positive(),
    appVersion: z.string().min(1).max(120),
    schemaVersion: z.number().int().nonnegative(),
    profileStateSchemaVersion: z.number().int().nonnegative(),
    createdAt: z.string().min(1).max(80),
    sourcePlatform: z.string().min(1).max(40),
    sourcePlatformLabel: z.string().min(1).max(80),
    sourceProfileId: z.string().min(1).max(200).optional(),
    sourceProfileName: z.string().min(1).max(200).optional(),
    stats: backupStatsSchema,
    files: z.array(backupFileEntrySchema).max(BACKUP_MAX_ENTRIES),
    redactedSecrets: z.array(z.string().min(1).max(200)).max(64),
    excluded: excludedNoticeSchema,
    notes: z.array(z.string().min(1).max(300)).max(32).optional()
  })
)

export const BackupSummarySchema = lazyZodSchema(() =>
  z.object({
    backupPath: z.string().min(1).max(4096),
    createdAt: z.string().min(1).max(80),
    appVersion: z.string().min(1).max(120),
    schemaVersion: z.number().int().nonnegative(),
    profileStateSchemaVersion: z.number().int().nonnegative(),
    sourcePlatform: z.string().min(1).max(40),
    sourcePlatformLabel: z.string().min(1).max(80),
    sourceProfileId: z.string().min(1).max(200).optional(),
    sourceProfileName: z.string().min(1).max(200).optional(),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    stats: backupStatsSchema,
    redactedSecrets: z.array(z.string().min(1).max(200)).max(64),
    excluded: excludedNoticeSchema
  })
)

export const BackupExportRecordSchema = lazyZodSchema(() =>
  z.object({
    backupPath: z.string().min(1).max(4096),
    completedAt: z.number(),
    sizeBytes: z.number().int().nonnegative(),
    fileCount: z.number().int().nonnegative()
  })
)

export const BackupRestoreResultSchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(['applied', 'rolled-back', 'rollback-failed']),
    completedAt: z.number(),
    backupPath: z.string().min(1).max(4096),
    safetyBackupPath: z.string().max(4096).optional(),
    summary: BackupSummarySchema.optional(),
    error: z.string().max(2000).optional(),
    signInRequired: z.boolean().optional()
  })
)

export const BackupPendingRestoreSchema = lazyZodSchema(() =>
  z.object({
    schemaVersion: z.literal(1),
    operationId: z
      .string()
      .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu),
    phase: z.enum(['prepared', 'applying', 'applied']),
    preparedAt: z.number(),
    backupPath: z.string().min(1).max(4096),
    safetyBackupPath: z.string().min(1).max(4096),
    destinationProfileId: z.string().min(1).max(200),
    summary: BackupSummarySchema
  })
)

export const BackupRestorePathParamsSchema = lazyZodSchema(() =>
  z.object({
    path: z.string().trim().min(1).max(4096).optional()
  })
)

export const BackupRestoreRestoreParamsSchema = lazyZodSchema(() =>
  z.object({
    backupPath: z.string().trim().min(1).max(4096),
    confirm: z.literal(true)
  })
)

export const BACKUP_MISSING_PATH_KINDS = ['folderWorkspace', 'projectHostSetup'] as const
export type BackupMissingPathKind = (typeof BACKUP_MISSING_PATH_KINDS)[number]

export type BackupMissingPathEntry = {
  kind: BackupMissingPathKind
  id: string
  hostId?: string
  name: string
  path: string
  targetKind?: 'git' | 'folder'
}

export type BackupMissingPathsResult = {
  entries: BackupMissingPathEntry[]
}

export type BackupRelocatePathParams = {
  kind: BackupMissingPathKind
  id: string
  hostId?: string
  path: string
}

export type BackupRelocatePathResult = {
  kind: BackupMissingPathKind
  id: string
  path: string
}

export const BackupRelocatePathParamsSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(BACKUP_MISSING_PATH_KINDS),
    id: z.string().trim().min(1).max(200),
    hostId: z.string().trim().min(1).max(200).optional(),
    path: z.string().trim().min(1).max(4096)
  })
)
