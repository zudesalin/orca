import type React from 'react'
import { useId, useState } from 'react'
import { CalendarClock, Loader2 } from 'lucide-react'
import {
  AUTO_BACKUP_KEEP_COUNT,
  isValidAutoBackupTime,
  type AutoBackupStatus
} from '../../../../../shared/backup-restore/auto-backup-contract'
import { formatFileSize } from '../../../../../shared/text/format-bytes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsRow, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { getGeneralBackupRestoreSearchEntries } from './general-backup-restore-search'
import { formatBackupMoment } from './backup-restore-format'

type BackupRestoreAutoBackupSectionProps = {
  status: AutoBackupStatus | null
  error: string | null
  enabled: boolean
  time: string
  busy: boolean
  inspecting: boolean
  onEnabledChange: (checked: boolean) => void
  onTimeCommit: (value: string) => void
  onRunNow: () => void
  onInspect: (backupPath: string) => void
}

export function BackupRestoreAutoBackupSection(
  props: BackupRestoreAutoBackupSectionProps
): React.JSX.Element {
  const t = useTranslate()
  const entries = getGeneralBackupRestoreSearchEntries()
  const timeInputId = useId()
  const [timeDraft, setTimeDraft] = useState(props.time)
  const [prevTime, setPrevTime] = useState(props.time)
  if (props.time !== prevTime) {
    setPrevTime(props.time)
    setTimeDraft(props.time)
  }

  const autoRunning = props.busy || props.status?.running === true
  const autoKeepCount = props.status?.keepCount ?? AUTO_BACKUP_KEEP_COUNT
  const lastAttempt = props.status?.lastAttempt
  const lastAutoSuccess = props.status?.lastSuccess
  const automaticBackups = props.status?.backups ?? []
  const nextAutoAt = props.status?.nextScheduledAt

  const commitTime = (value: string): void => {
    if (!isValidAutoBackupTime(value)) {
      setTimeDraft(props.time)
      return
    }
    setTimeDraft(value)
    props.onTimeCommit(value)
  }

  return (
    <SearchableSetting
      id={entries.autoBackup.id}
      title={entries.autoBackup.title}
      description={entries.autoBackup.description}
      keywords={entries.autoBackup.keywords}
    >
      <div className="text-xs">
        <SettingsSwitchRow
          label={t('settings.general.backupRestore.auto.enableLabel', 'Daily automatic backup')}
          description={t(
            'settings.general.backupRestore.auto.enableDescription',
            'Backs up all local Orca data once a day while Orca is open. A missed backup runs after Orca opens.'
          )}
          checked={props.enabled}
          onChange={props.onEnabledChange}
          setting="autoBackupEnabled"
        />
        <SettingsRow
          label={t('settings.general.backupRestore.auto.timeLabel', 'Backup time')}
          description={t(
            'settings.general.backupRestore.auto.timeDescription',
            'Local time each day for the automatic backup.'
          )}
          htmlFor={timeInputId}
          setting="autoBackupTime"
          control={
            <Input
              id={timeInputId}
              type="time"
              value={timeDraft}
              onChange={(event) => {
                const value = event.target.value
                setTimeDraft(value)
                if (isValidAutoBackupTime(value)) {
                  props.onTimeCommit(value)
                }
              }}
              onBlur={(event) => commitTime(event.target.value)}
              className="h-7 w-28"
            />
          }
        />
        <div className="space-y-2 py-3">
          <p className="text-muted-foreground">
            {t(
              'settings.general.backupRestore.auto.retentionNote',
              'Keeps the {{count}} most recent automatic backups. Manual exports and pre-restore safety backups are never removed.',
              { count: autoKeepCount }
            )}
          </p>
          <div className="space-y-0.5 text-muted-foreground">
            {lastAttempt ? (
              <div>
                {t('settings.general.backupRestore.auto.lastBackupLabel', 'Last automatic backup')}:{' '}
                <span className="text-foreground">
                  {formatBackupMoment(lastAttempt.completedAt)}
                </span>
                {' · '}
                <span
                  className={
                    lastAttempt.status === 'success' ? 'text-status-success' : 'text-destructive'
                  }
                >
                  {lastAttempt.status === 'success'
                    ? t('settings.general.backupRestore.auto.lastResultSuccess', 'Succeeded')
                    : t('settings.general.backupRestore.auto.lastResultFailed', 'Failed')}
                </span>
              </div>
            ) : lastAutoSuccess ? (
              <div>
                {t('settings.general.backupRestore.auto.lastBackupLabel', 'Last automatic backup')}:{' '}
                <span className="text-foreground">
                  {formatBackupMoment(lastAutoSuccess.completedAt)}
                </span>
              </div>
            ) : props.status ? (
              <p>
                {t(
                  'settings.general.backupRestore.auto.noBackups',
                  'No automatic backup has run yet.'
                )}
              </p>
            ) : null}
            {props.enabled ? (
              nextAutoAt !== undefined ? (
                <div>
                  {t(
                    'settings.general.backupRestore.auto.nextBackupLabel',
                    'Next automatic backup'
                  )}
                  : <span className="text-foreground">{formatBackupMoment(nextAutoAt)}</span>
                </div>
              ) : null
            ) : (
              <p>
                {t(
                  'settings.general.backupRestore.auto.nextBackupDisabled',
                  'Automatic backup is off.'
                )}
              </p>
            )}
          </div>
          {lastAttempt?.status === 'failed' && lastAttempt.error ? (
            <p role="alert" className="break-words text-destructive">
              {t(
                'settings.general.backupRestore.auto.lastFailed',
                'Last automatic backup failed: {{error}}',
                { error: lastAttempt.error }
              )}
            </p>
          ) : null}
          {props.error ? (
            <p role="alert" className="break-words text-destructive">
              {props.error}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7"
              disabled={autoRunning}
              onClick={props.onRunNow}
            >
              {autoRunning ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <CalendarClock className="size-3.5" />
              )}
              {autoRunning
                ? t('settings.general.backupRestore.auto.backingUp', 'Backing up…')
                : t('settings.general.backupRestore.auto.backupNow', 'Back up now')}
            </Button>
          </div>
          <p className="text-muted-foreground">
            {t(
              'settings.general.backupRestore.auto.restoreHint',
              'Automatic backups use the same format as manual backups. Restore one with Restore, or choose Restore backup above.'
            )}
          </p>
          {automaticBackups.length > 0 ? (
            <div className="space-y-1">
              <p className="font-medium text-foreground">
                {t('settings.general.backupRestore.auto.listTitle', 'Automatic backups')}
              </p>
              <ul className="space-y-1">
                {automaticBackups.map((entry) => (
                  <li
                    key={entry.backupPath}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                  >
                    <span className="min-w-0 break-all">
                      <span className="text-foreground">
                        {formatBackupMoment(entry.completedAt)}
                      </span>
                      <span> · {formatFileSize(entry.sizeBytes, 'up')}</span>
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0"
                      disabled={props.busy}
                      onClick={() => props.onInspect(entry.backupPath)}
                    >
                      {props.inspecting ? <Loader2 className="size-3.5 animate-spin" /> : null}
                      {t('settings.general.backupRestore.auto.restoreEntry', 'Restore')}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      </div>
    </SearchableSetting>
  )
}
