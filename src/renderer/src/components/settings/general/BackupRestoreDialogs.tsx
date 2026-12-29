import type React from 'react'
import { Loader2, RefreshCw, Upload } from 'lucide-react'
import type { BackupSummary } from '../../../../../shared/backup-restore/backup-restore-contract'
import { formatFileSize } from '../../../../../shared/text/format-bytes'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'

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

export function RestoreConfirmDialog(props: {
  summary: BackupSummary | null
  busy: boolean
  error: string | null
  onCancel: () => void
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { summary, busy, error, onCancel, onConfirm } = props
  return (
    <Dialog
      open={summary !== null}
      onOpenChange={(open) => {
        if (!open && !busy) {
          onCancel()
        }
      }}
    >
      <DialogContent size="form" busy={busy} initialFocus="cancel" scrollable>
        {summary ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {t('settings.general.backupRestore.confirmTitle', 'Restore this backup?')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'settings.general.backupRestore.confirmDescription',
                  'Orca will merge this backup into your current data when it restarts. Newer local data is kept, and missing data from the backup is added.'
                )}
              </DialogDescription>
            </DialogHeader>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmCreated', 'Created')}
              </dt>
              <dd className="text-foreground">{formatMoment(summary.createdAt)}</dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmSourceOs', 'Source')}
              </dt>
              <dd className="text-foreground">{summary.sourcePlatformLabel}</dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmVersion', 'Version')}
              </dt>
              <dd className="text-foreground">{summary.appVersion}</dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmProfile', 'Profile')}
              </dt>
              <dd className="text-foreground">
                {summary.sourceProfileName ?? summary.sourceProfileId ?? '—'}
              </dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmContents', 'Contents')}
              </dt>
              <dd className="text-foreground">
                {t(
                  'settings.general.backupRestore.confirmContentsValue',
                  '{{files}} files · {{size}}',
                  {
                    files: summary.fileCount,
                    size: formatFileSize(summary.totalBytes, 'up')
                  }
                )}
              </dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmData', 'Data')}
              </dt>
              <dd className="text-foreground">
                {t(
                  'settings.general.backupRestore.confirmDataSummary',
                  '{{bots}} bots · {{projects}} projects · {{worktrees}} worktrees · {{items}} items · {{chats}} chats · {{runs}} runs',
                  {
                    bots: summary.stats.bots,
                    projects: summary.stats.projects,
                    worktrees: summary.stats.worktrees,
                    items: summary.stats.botItems,
                    chats: summary.stats.chatSessions,
                    runs: summary.stats.runs
                  }
                )}
              </dd>
              <dt className="text-muted-foreground">
                {t('settings.general.backupRestore.confirmPath', 'Backup file')}
              </dt>
              <dd className="font-mono text-2xs break-all text-foreground">{summary.backupPath}</dd>
            </dl>
            {summary.redactedSecrets.length > 0 ? (
              <div className="space-y-1 text-xs">
                <p className="font-medium text-foreground">
                  {t(
                    'settings.general.backupRestore.confirmRedactedSecretsTitle',
                    'Sign-in secrets removed from this backup'
                  )}
                </p>
                <p className="text-muted-foreground">
                  {t(
                    'settings.general.backupRestore.confirmRedactedSecrets',
                    'These are not included in the backup; your local credentials are kept, and you will sign in again only if they are missing:'
                  )}
                </p>
                <p className="font-mono text-2xs break-words text-muted-foreground">
                  {summary.redactedSecrets.join(', ')}
                </p>
              </div>
            ) : null}
            <div className="space-y-1 text-[13px]">
              <DialogWarning>
                {t(
                  'settings.general.backupRestore.confirmOverwriteWarning',
                  'Incremental merge: current local data is kept. Backup data fills in what is missing and updates only older local items.'
                )}
              </DialogWarning>
              <DialogWarning>
                {t(
                  'settings.general.backupRestore.confirmSafetyBackupWarning',
                  'A backup of your current data is saved automatically before restoring.'
                )}
              </DialogWarning>
              <DialogWarning>
                {t(
                  'settings.general.backupRestore.confirmRestartWarning',
                  'Orca must restart to finish restoring.'
                )}
              </DialogWarning>
              <DialogWarning>
                {t(
                  'settings.general.backupRestore.confirmSignInWarning',
                  'Sign-in sessions and machine-bound credentials are not included; local credentials are kept, and you will sign in again only if needed.'
                )}
              </DialogWarning>
            </div>
            {error ? <DialogError>{error}</DialogError> : null}
            <DialogFooter>
              <DialogCancel disabled={busy}>
                {t('settings.general.backupRestore.confirmCancel', 'Cancel')}
              </DialogCancel>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={onConfirm}
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Upload className="size-3.5" />
                )}
                {busy
                  ? t('settings.general.backupRestore.confirmRestoring', 'Restoring…')
                  : t('settings.general.backupRestore.confirmAction', 'Restore backup')}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

export function RestartPromptDialog(props: {
  open: boolean
  backupPath: string
  relaunching: boolean
  restartFailed: boolean
  onClose: () => void
  onRelaunch: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { open, backupPath, relaunching, restartFailed, onClose, onRelaunch } = props
  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !relaunching) {
          onClose()
        }
      }}
    >
      <DialogContent size="form" busy={relaunching} initialFocus="cancel" scrollable>
        <DialogHeader>
          <DialogTitle>
            {t(
              'settings.general.backupRestore.restartRequiredTitle',
              'Restart Orca to finish restoring'
            )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'settings.general.backupRestore.restartRequiredDescription',
              'The backup from {{path}} is ready. Restart Orca now to merge it into your current data; newer local data is kept until then.',
              { path: backupPath }
            )}
          </DialogDescription>
        </DialogHeader>
        {restartFailed ? (
          <p role="alert" className="text-[13px] break-words text-destructive">
            {t(
              'settings.general.backupRestore.restartManualInstructions',
              'Orca could not restart automatically. Quit Orca completely, then open it again to finish restoring.'
            )}
          </p>
        ) : null}
        <DialogFooter>
          <DialogCancel disabled={relaunching}>
            {t('settings.general.backupRestore.restartLater', 'Later')}
          </DialogCancel>
          <Button type="button" size="sm" disabled={relaunching} onClick={onRelaunch}>
            {relaunching ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RefreshCw className="size-3.5" />
            )}
            {relaunching
              ? t('settings.general.backupRestore.restarting', 'Restarting…')
              : t('settings.general.backupRestore.restartNow', 'Restart Orca now')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
