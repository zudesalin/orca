import type React from 'react'
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Download, Loader2, RefreshCw, Upload } from 'lucide-react'
import type {
  BackupExportResult,
  BackupInspectResult,
  BackupMissingPathsResult,
  BackupRestorePrepareResult,
  BackupRestoreStatus,
  BackupSummary
} from '../../../../../shared/backup-restore/backup-restore-contract'
import { formatFileSize } from '../../../../../shared/text/format-bytes'
import { Button } from '@/components/ui/button'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { requestOpenMissingPathsDialog } from '../../backup-restore/missing-paths-events'
import { getGeneralBackupRestoreSearchEntries } from './general-backup-restore-search'
import { RestartPromptDialog, RestoreConfirmDialog } from './BackupRestoreDialogs'

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function formatMoment(value: string | number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }
  try {
    return uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'medium' }).format(date)
  } catch {
    return date.toISOString()
  }
}

type BusyAction = 'export' | 'inspect' | 'restore' | null

export function BackupRestoreSection(): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const entries = getGeneralBackupRestoreSearchEntries()
  const mountedRef = useMountedRef()
  const [status, setStatus] = useState<BackupRestoreStatus | null>(null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmSummary, setConfirmSummary] = useState<BackupSummary | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [restartPromptOpen, setRestartPromptOpen] = useState(false)
  const [preparedBackupPath, setPreparedBackupPath] = useState<string | null>(null)
  const [relaunching, setRelaunching] = useState(false)
  const [restartFailed, setRestartFailed] = useState(false)
  const [missingPathCount, setMissingPathCount] = useState(0)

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

  useEffect(() => {
    void refreshStatus()
    void refreshMissingPaths()
  }, [refreshStatus, refreshMissingPaths])

  if (!matchesSettingsSearch(query, entries.backupRestore)) {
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

  const handleChooseRestore = async (): Promise<void> => {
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
        {}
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
                <span className="text-foreground">{formatMoment(lastExport.completedAt)}</span>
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
          {missingPathCount > 0 ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-medium text-status-warning-text">
                  {t(
                    'settings.general.backupRestore.missingPathsTitle',
                    'Some folders on this computer could not be found'
                  )}
                </p>
                <p className="text-xs break-words text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.missingPathsSettingsDescription',
                    '{{count}} restored workspace or project folders are missing on this computer. Choose their new locations, then reload Orca.',
                    { count: missingPathCount }
                  )}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => requestOpenMissingPathsDialog()}
              >
                {t('settings.general.backupRestore.missingPathsAction', 'Locate folders…')}
              </Button>
            </div>
          ) : null}
          {pending ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-status-warning-border bg-status-warning-background px-3 py-2.5">
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="text-sm font-medium text-status-warning-text">
                  {t(
                    'settings.general.backupRestore.restartRequiredTitle',
                    'Restart Orca to finish restoring'
                  )}
                </p>
                <p className="text-xs break-words text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.pendingRestoreLabel',
                    'Prepared from {{path}}. The backup will be merged the next time Orca starts.',
                    { path: pending.backupPath }
                  )}
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="default"
                className="shrink-0"
                disabled={relaunching}
                onClick={() => {
                  setRestartFailed(false)
                  setRestartPromptOpen(true)
                }}
              >
                <RefreshCw className="size-3.5" />
                {t('settings.general.backupRestore.restartNow', 'Restart Orca now')}
              </Button>
            </div>
          ) : null}
          {lastRestore ? (
            lastRestore.status === 'applied' ? (
              <div className="space-y-1 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs">
                <p className="flex items-center gap-1.5 font-medium text-foreground">
                  <CheckCircle2 className="size-3.5 text-status-success" />
                  {t('settings.general.backupRestore.restoredTitle', 'Backup restored and merged')}
                </p>
                <p className="break-words text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.restoredDescription',
                    'Restored {{path}} on {{date}}.',
                    {
                      path: lastRestore.backupPath,
                      date: formatMoment(lastRestore.completedAt)
                    }
                  )}
                </p>
                <p className="text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.restoredMergeNote',
                    'Newer local data was kept; missing data from the backup was added. Your local sign-in credentials were kept.'
                  )}
                </p>
                <p className="text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.signInAgainNotice',
                    'Sign in again to reconnect your accounts and sync.'
                  )}
                </p>
              </div>
            ) : (
              <div className="flex items-start gap-2 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                <div className="min-w-0 space-y-0.5">
                  <p className="font-medium text-foreground">
                    {lastRestore.status === 'rollback-failed'
                      ? t(
                          'settings.general.backupRestore.restoreRollbackFailedTitle',
                          'Restore failed and automatic rollback did not finish'
                        )
                      : t(
                          'settings.general.backupRestore.restoreFailedTitle',
                          'Restore was rolled back'
                        )}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {lastRestore.status === 'rollback-failed'
                      ? t(
                          'settings.general.backupRestore.restoreRollbackFailedDescription',
                          'Previous data may be incomplete. A safety backup was saved at {{path}}.',
                          { path: lastRestore.safetyBackupPath ?? '—' }
                        )
                      : t(
                          'settings.general.backupRestore.restoreFailedDescription',
                          'Your previous data was kept.'
                        )}
                  </p>
                  {lastRestore.error ? (
                    <p className="break-words text-destructive">{lastRestore.error}</p>
                  ) : null}
                </div>
              </div>
            )
          ) : null}
        </div>
      </SearchableSetting>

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
