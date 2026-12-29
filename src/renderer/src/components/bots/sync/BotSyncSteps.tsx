import { Button } from '@/components/ui/button'
import { DialogFooter } from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { BotSyncPushResult } from '../../../../../shared/computer-sync/bot-sync-protocol'
import { botSyncErrorMessage } from './bot-sync-client'
import { type ResolvedTarget, totalAdded, totalSkipped } from './bot-sync-dialog-utils'
import { ConflictList, StatsTable, TargetSummary } from './BotSyncDialogParts'

export function BotSyncPreviewStep({
  hostName,
  target,
  result,
  error,
  syncing,
  onBack,
  onSync,
  onClose
}: {
  hostName: string
  target: ResolvedTarget | null
  result: BotSyncPushResult
  error: unknown
  syncing: boolean
  onBack: () => void
  onSync: () => void
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const added = totalAdded(result.stats)
  const skipped = totalSkipped(result.stats)
  const hasChanges = added > 0 || result.target.created
  return (
    <>
      {target ? <TargetSummary hostName={hostName} target={target} /> : null}
      {result.projectRoot ? (
        <p
          data-bot-sync-project-root=""
          className="truncate font-mono text-[11px] text-muted-foreground"
          title={result.projectRoot}
        >
          {t('bots.sync.projectRoot', 'Target folder: {{path}}', { path: result.projectRoot })}
        </p>
      ) : null}
      <p className="text-sm text-foreground">
        {result.target.created
          ? t('bots.sync.preview.creating', 'A new bot will be created on the target computer.')
          : t(
              'bots.sync.preview.existing',
              'The existing bot stays in place; only missing content is added.'
            )}
      </p>
      <p data-bot-sync-summary="" className="text-xs text-muted-foreground">
        {t('bots.sync.preview.summary', '{{added}} to add · {{skipped}} skipped', {
          added,
          skipped
        })}
      </p>
      {!hasChanges ? (
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
          {t(
            'bots.sync.preview.empty',
            'Everything selected is already on the target computer. Nothing will be added.'
          )}
        </p>
      ) : null}
      <StatsTable stats={result.stats} />
      <ConflictList conflicts={result.conflicts} />
      {error !== null ? <DialogError>{botSyncErrorMessage(t, error)}</DialogError> : null}
      <DialogFooter
        start={
          <Button type="button" variant="ghost" size="sm" disabled={syncing} onClick={onBack}>
            {t('bots.sync.actions.back', 'Back')}
          </Button>
        }
      >
        {hasChanges ? (
          <Button type="button" data-bot-sync-sync="" disabled={syncing} onClick={onSync}>
            {syncing
              ? t('bots.sync.actions.syncing', 'Syncing…')
              : t('bots.sync.actions.sync', 'Sync now')}
          </Button>
        ) : (
          <Button type="button" onClick={onClose}>
            {t('bots.sync.actions.done', 'Done')}
          </Button>
        )}
      </DialogFooter>
    </>
  )
}

export function BotSyncResultStep({
  result,
  onClose
}: {
  result: BotSyncPushResult
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const added = totalAdded(result.stats)
  return (
    <>
      {result.projectRoot ? (
        <p
          data-bot-sync-project-root=""
          className="truncate font-mono text-[11px] text-muted-foreground"
          title={result.projectRoot}
        >
          {t('bots.sync.projectRoot', 'Target folder: {{path}}', { path: result.projectRoot })}
        </p>
      ) : null}
      {added === 0 ? (
        <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
          {t(
            'bots.sync.result.noChanges',
            'Everything was already on the target computer. Nothing was changed.'
          )}
        </p>
      ) : (
        <p data-bot-sync-summary="" className="text-xs text-muted-foreground">
          {t('bots.sync.preview.summary', '{{added}} to add · {{skipped}} skipped', {
            added,
            skipped: totalSkipped(result.stats)
          })}
        </p>
      )}
      <StatsTable stats={result.stats} />
      <ConflictList conflicts={result.conflicts} />
      <DialogFooter>
        <Button type="button" onClick={onClose}>
          {t('bots.sync.actions.done', 'Done')}
        </Button>
      </DialogFooter>
    </>
  )
}
