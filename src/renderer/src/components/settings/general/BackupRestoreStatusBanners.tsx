import type React from 'react'
import { AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react'
import type { BackupRestoreStatus } from '../../../../../shared/backup-restore/backup-restore-contract'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { requestOpenMissingPathsDialog } from '../../backup-restore/missing-paths-events'
import { formatBackupMoment } from './backup-restore-format'

type BackupRestoreStatusBannersProps = {
  pending: BackupRestoreStatus['pendingRestore']
  lastRestore: BackupRestoreStatus['lastRestore']
  missingPathCount: number
  relaunching: boolean
  onRestart: () => void
}

export function BackupRestoreStatusBanners(
  props: BackupRestoreStatusBannersProps
): React.JSX.Element {
  const t = useTranslate()
  const { pending, lastRestore, missingPathCount, relaunching, onRestart } = props

  return (
    <>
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
            onClick={onRestart}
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
                  date: formatBackupMoment(lastRestore.completedAt)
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
    </>
  )
}
