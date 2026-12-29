import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Loader2, Upload } from 'lucide-react'
import {
  DEFAULT_AUTO_BACKUP_ENABLED,
  DEFAULT_AUTO_BACKUP_TIME,
  isValidAutoBackupTime,
  type AutoBackupStatus
} from '../../../../../shared/backup-restore/auto-backup-contract'
import type {
  BackupExportResult,
  BackupInspectResult,
  BackupMissingPathsResult,
  BackupRestorePrepareResult,
  BackupRestoreStatus,
  BackupSummary
} from '../../../../../shared/backup-restore/backup-restore-contract'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { formatFileSize } from '../../../../../shared/text/format-bytes'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getGeneralBackupRestoreSearchEntries } from './general-backup-restore-search'
import { BackupRestoreAutoBackupSection } from './BackupRestoreAutoBackupSection'
import { BackupRestoreStatusBanners } from './BackupRestoreStatusBanners'
import { RestartPromptDialog, RestoreConfirmDialog } from './BackupRestoreDialogs'
import { formatBackupMoment } from './backup-restore-format'

const EMPTY_SETTINGS: Partial<GlobalSettings> = {}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

type BusyAction = 'export' | 'inspect' | 'restore' | null

type BackupRestoreSectionProps = {
  settings?: Partial<GlobalSettings> | null
  updateSettings?: (updates: Partial<GlobalSettings>) => Promise<void> | void
}

export function BackupRestoreSection(
  props: BackupRestoreSectionProps = {}
): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const storeSettings = useAppStoreKey('settings')
  const settings = props.settings ?? storeSettings ?? EMPTY_SETTINGS
  const updateSettings = props.updateSettings ?? appStoreActions.updateSettings
  const entries = getGeneralBackupRestoreSearchEntries()
  const mountedRef = useMountedRef()
  const [status, setStatus] = useState<BackupRestoreStatus | null>(null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const [error, setError] = useState<string | null>(null)
  const [autoStatus, setAutoStatus] = useState<AutoBackupStatus | null>(null)
  const [autoError, setAutoError] = useState<string | null>(null)
  const [autoBusy, setAutoBusy] = useState(false)
  const [confirmSummary, setConfirmSummary] = useState<BackupSummary | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [restartPromptOpen, setRestartPromptOpen] = useState(false)
  const [preparedBackupPath, setPreparedBackupPath] = useState<string | null>(null)
  const [relaunching, setRelaunching] = useState(false)
  const [restartFailed, setRestartFailed] = useState(false)
  const [missingPathCount, setMissingPathCount] = useState(0)

  const autoEnabled = settings.autoBackupEnabled ?? DEFAULT_AUTO_BACKUP_ENABLED
  const autoTime = isValidAutoBackupTime(settings.autoBackupTime)
    ? settings.autoBackupTime
    : DEFAULT_AUTO_BACKUP_TIME

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const next = await callRuntimeRpc<BackupRestoreStatus>(
        { kind: 'local' },
        'backupRestore.status',
        null
      )
      if (mountedRef.current) {
        setStatus(next)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(messageOf(cause))
      }
    }
  }, [mountedRef])

  const refreshMissingPaths = useCallback(async (): Promise<void> => {
    try {
      const result = await callRuntimeRpc<BackupMissingPathsResult>(
        { kind: 'local' },
        'backupRestore.missingPaths',
        null
      )
      if (mountedRef.current) {
        setMissingPathCount(result.entries.length)
      }
    } catch {
      // Missing-path hints are optional; restoration itself still works.
    }
  }, [mountedRef])

  const refreshAutoStatus = useCallback(
    async (preserveError = false): Promise<void> => {
      try {
        const next = await callRuntimeRpc<AutoBackupStatus>(
          { kind: 'local' },
          'backupRestore.autoBackupStatus',
          null
        )
        if (mountedRef.current) {
          setAutoStatus(next)
          if (!preserveError) {
            setAutoError(null)
          }
        }
      } catch (cause) {
        if (mountedRef.current) {
          setAutoError(messageOf(cause))
        }
      }
    },
    [mountedRef]
  )

  useEffect(() => {
    void refreshStatus()
    void refreshMissingPaths()
    void refreshAutoStatus()
  }, [refreshStatus, refreshMissingPaths, refreshAutoStatus])

  const autoScheduleKey = `${autoEnabled ? '1' : '0'}|${autoTime}`
  const lastAutoScheduleKey = useRef(autoScheduleKey)
  useEffect(() => {
    if (lastAutoScheduleKey.current === autoScheduleKey) {
      return
    }
    lastAutoScheduleKey.current = autoScheduleKey
    void refreshAutoStatus()
  }, [autoScheduleKey, refreshAutoStatus])

  if (
    !matchesSettingsSearch(query, entries.backupRestore) &&
    !matchesSettingsSearch(query, entries.autoBackup)
  ) {
    return null
  }

  const handleExport = async (): Promise<void> => {
    if (busyAction) {
      return
    }
    setBusyAction('export')
    setError(null)
    try {
      const result = await callRuntimeRpc<BackupExportResult>(
        { kind: 'local' },
        'backupRestore.export',
        {}
      )
      if (result.canceled) {
        return
      }
      await refreshStatus()
    } catch (cause) {
      if (mountedRef.current) {
        setError(messageOf(cause))
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const inspectBackup = async (backupPath?: string): Promise<void> => {
    if (busyAction) {
      return
    }
    setBusyAction('inspect')
    setError(null)
    setDialogError(null)
    try {
      const result = await callRuntimeRpc<BackupInspectResult>(
        { kind: 'local' },
        'backupRestore.inspect',
        backupPath === undefined ? {} : { path: backupPath }
      )
      if (result.canceled) {
        return
      }
      if (mountedRef.current) {
        setConfirmSummary(result.summary)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setError(messageOf(cause))
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const handleChooseRestore = (): Promise<void> => inspectBackup()

  const handleConfirmRestore = async (): Promise<void> => {
    if (!confirmSummary || busyAction) {
      return
    }
    setBusyAction('restore')
    setDialogError(null)
    setError(null)
    try {
      const result = await callRuntimeRpc<BackupRestorePrepareResult>(
        { kind: 'local' },
        'backupRestore.restore',
        { backupPath: confirmSummary.backupPath, confirm: true }
      )
      if (mountedRef.current) {
        setConfirmSummary(null)
        setPreparedBackupPath(result.backupPath)
        setRestartFailed(false)
        setRestartPromptOpen(true)
      }
      await refreshStatus()
      await refreshMissingPaths()
    } catch (cause) {
      if (mountedRef.current) {
        setDialogError(messageOf(cause))
      }
    } finally {
      if (mountedRef.current) {
        setBusyAction(null)
      }
    }
  }

  const handleRelaunch = async (): Promise<void> => {
    if (relaunching) {
      return
    }
    setRelaunching(true)
    setRestartFailed(false)
    try {
      await window.api.app.relaunch()
    } catch {
      if (mountedRef.current) {
        setRelaunching(false)
        setRestartFailed(true)
      }
    }
  }

  const handleAutoEnabledChange = (checked: boolean): void => {
    setAutoError(null)
    void Promise.resolve(updateSettings({ autoBackupEnabled: checked })).catch((cause: unknown) => {
      if (mountedRef.current) {
        setAutoError(messageOf(cause))
      }
    })
  }

  const commitAutoTime = (value: string): void => {
    if (!isValidAutoBackupTime(value) || value === autoTime) {
      return
    }
    setAutoError(null)
    void Promise.resolve(updateSettings({ autoBackupTime: value })).catch((cause: unknown) => {
      if (mountedRef.current) {
        setAutoError(messageOf(cause))
      }
    })
  }

  const handleRunAutoBackup = async (): Promise<void> => {
    if (busyAction || autoBusy) {
      return
    }
    setAutoBusy(true)
    setAutoError(null)
    try {
      const next = await callRuntimeRpc<AutoBackupStatus>(
        { kind: 'local' },
        'backupRestore.runAutoBackup',
        null
      )
      if (mountedRef.current) {
        setAutoStatus(next)
      }
    } catch (cause) {
      if (mountedRef.current) {
        setAutoError(messageOf(cause))
      }
      await refreshAutoStatus(true)
    } finally {
      if (mountedRef.current) {
        setAutoBusy(false)
      }
    }
  }

  const busy = busyAction !== null || status?.busy === true
  const pending = status?.pendingRestore
  const lastExport = status?.lastExport
  const lastRestore = status?.lastRestore
  const pendingPath = pending?.backupPath ?? preparedBackupPath ?? '—'

  return (
    <SettingsGroup
      id="general-backup-restore"
      title={entries.backupRestore.title}
      description={entries.backupRestore.description}
    >
      <SearchableSetting
        id={entries.backupRestore.id}
        title={entries.backupRestore.title}
        description={entries.backupRestore.description}
        keywords={entries.backupRestore.keywords}
      >
        <div className="space-y-3 py-3 text-xs">
          <p className="text-muted-foreground">
            {t(
              'settings.general.backupRestore.securityNotice',
              'Backups include local databases, settings, bots and attachments. Sign-in credentials, keys, logs and caches are left out; restoring merges data and keeps your local credentials.'
            )}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7"
              disabled={busy}
              onClick={() => void handleExport()}
            >
              {busyAction === 'export' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {busyAction === 'export'
                ? t('settings.general.backupRestore.exporting', 'Exporting…')
                : t('settings.general.backupRestore.exportButton', 'Export backup')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7"
              disabled={busy}
              onClick={() => void handleChooseRestore()}
            >
              {busyAction === 'inspect' || busyAction === 'restore' ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Upload className="size-3.5" />
              )}
              {busyAction === 'inspect'
                ? t('settings.general.backupRestore.inspecting', 'Checking backup…')
                : t('settings.general.backupRestore.restoreButton', 'Restore backup')}
            </Button>
          </div>
          {lastExport ? (
            <div className="space-y-0.5 text-muted-foreground">
              <div>
                {t('settings.general.backupRestore.lastExportLabel', 'Last backup')}:{' '}
                <span className="text-foreground">
                  {formatBackupMoment(lastExport.completedAt)}
                </span>
                {' · '}
                <span className="text-foreground">
                  {t(
                    'settings.general.backupRestore.lastExportMeta',
                    '{{files}} files · {{size}}',
                    {
                      files: lastExport.fileCount,
                      size: formatFileSize(lastExport.sizeBytes, 'up')
                    }
                  )}
                </span>
              </div>
              <div className="font-mono text-2xs break-all">{lastExport.backupPath}</div>
            </div>
          ) : (
            <p className="text-muted-foreground">
              {t('settings.general.backupRestore.noBackups', 'No backup has been exported yet.')}
            </p>
          )}
          {error ? (
            <p role="alert" className="text-xs break-words text-destructive">
              {error}
            </p>
          ) : null}
          <BackupRestoreStatusBanners
            pending={pending}
            lastRestore={lastRestore}
            missingPathCount={missingPathCount}
            relaunching={relaunching}
            onRestart={() => {
              setRestartFailed(false)
              setRestartPromptOpen(true)
            }}
          />
        </div>
      </SearchableSetting>

      <BackupRestoreAutoBackupSection
        status={autoStatus}
        error={autoError}
        enabled={autoEnabled}
        time={autoTime}
        busy={busy || autoBusy}
        inspecting={busyAction === 'inspect'}
        onEnabledChange={handleAutoEnabledChange}
        onTimeCommit={commitAutoTime}
        onRunNow={() => void handleRunAutoBackup()}
        onInspect={(backupPath) => void inspectBackup(backupPath)}
      />

      <RestoreConfirmDialog
        summary={confirmSummary}
        busy={busyAction === 'restore'}
        error={dialogError}
        onCancel={() => {
          setConfirmSummary(null)
          setDialogError(null)
        }}
        onConfirm={() => void handleConfirmRestore()}
      />
      <RestartPromptDialog
        open={restartPromptOpen}
        backupPath={pendingPath}
        relaunching={relaunching}
        restartFailed={restartFailed}
        onClose={() => {
          setRestartPromptOpen(false)
          setRestartFailed(false)
        }}
        onRelaunch={() => void handleRelaunch()}
      />
    </SettingsGroup>
  )
}
