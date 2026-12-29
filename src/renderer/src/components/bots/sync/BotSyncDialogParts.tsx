import { Monitor } from 'lucide-react'
import { Checkbox } from '@/components/ui/checkbox'
import { useTranslate } from '@/i18n/use-translate'
import type { BotSyncStats } from '../../../../../shared/computer-sync/bot-sync-protocol'
import { formatBytes, type ResolvedTarget } from './bot-sync-dialog-utils'

export function StatsTable({ stats }: { stats: BotSyncStats }): React.JSX.Element {
  const t = useTranslate()
  const rows: readonly {
    key: keyof BotSyncStats
    label: string
    format?: (value: number) => string
  }[] = [
    { key: 'sessions', label: t('bots.sync.stats.sessions', 'Sessions') },
    { key: 'messages', label: t('bots.sync.stats.messages', 'Messages') },
    { key: 'files', label: t('bots.sync.stats.files', 'Files') },
    { key: 'config', label: t('bots.sync.stats.config', 'Settings keys') },
    { key: 'items', label: t('bots.sync.stats.items', 'Items') },
    { key: 'projects', label: t('bots.sync.stats.projects', 'Projects') },
    { key: 'workspaces', label: t('bots.sync.stats.workspaces', 'Workspaces') },
    { key: 'projectDirs', label: t('bots.sync.stats.projectDirs', 'Folders') },
    { key: 'projectFiles', label: t('bots.sync.stats.projectFiles', 'Project files') },
    {
      key: 'projectBytes',
      label: t('bots.sync.stats.projectBytes', 'Project size'),
      format: formatBytes
    }
  ]
  return (
    <dl data-bot-sync-stats="" className="overflow-hidden rounded-lg border border-border text-sm">
      <div className="grid grid-cols-[minmax(0,1fr)_3rem_3rem] gap-x-3 border-b border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
        <span />
        <span className="text-right">{t('bots.sync.preview.addedColumn', 'Add')}</span>
        <span className="text-right">{t('bots.sync.preview.skippedColumn', 'Skip')}</span>
      </div>
      {rows.map((row) => (
        <div
          key={row.key}
          className="grid grid-cols-[minmax(0,1fr)_3rem_3rem] gap-x-3 border-b border-border px-3 py-1.5 last:border-b-0"
        >
          <dt className="min-w-0 truncate text-foreground">{row.label}</dt>
          <dd className="text-right font-medium tabular-nums text-foreground">
            {row.format ? row.format(stats[row.key].added) : stats[row.key].added}
          </dd>
          <dd className="text-right tabular-nums text-muted-foreground">
            {row.format ? row.format(stats[row.key].skipped) : stats[row.key].skipped}
          </dd>
        </div>
      ))}
    </dl>
  )
}

export function ConflictList({
  conflicts
}: {
  conflicts: readonly string[]
}): React.JSX.Element | null {
  const t = useTranslate()
  if (conflicts.length === 0) {
    return null
  }
  return (
    <div data-bot-sync-conflicts="" className="overflow-hidden rounded-lg border border-border">
      <div className="border-b border-border bg-muted/30 px-3 py-1.5 text-xs font-medium text-muted-foreground">
        {t('bots.sync.conflicts.title', 'Skipped because they already exist')}
      </div>
      <ul className="scrollbar-sleek max-h-24 overflow-y-auto px-3 py-1.5 font-mono text-[11px] leading-4 text-muted-foreground">
        {conflicts.map((conflict, index) => (
          <li key={`${conflict}-${index}`} className="truncate" title={conflict}>
            {conflict}
          </li>
        ))}
      </ul>
    </div>
  )
}

export function TargetSummary({
  hostName,
  target
}: {
  hostName: string
  target: ResolvedTarget
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      data-bot-sync-target-summary=""
      className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-foreground"
    >
      <Monitor className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <span>
        {target.createIfMissing
          ? t('bots.sync.target.createSummary', 'Creates {{name}} ({{id}}) on {{host}}', {
              name: target.botName,
              id: target.botId,
              host: hostName
            })
          : t('bots.sync.target.writeTo', 'Writes to {{host}} › {{name}} ({{id}})', {
              host: hostName,
              name: target.botName,
              id: target.botId
            })}
      </span>
    </p>
  )
}

export function ScopeRow({
  id,
  checked,
  onChange,
  title,
  hint
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  title: string
  hint: string
}): React.JSX.Element {
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2.5 transition-colors hover:bg-accent/40"
    >
      <Checkbox
        id={id}
        checked={checked}
        className="mt-0.5"
        onCheckedChange={(next) => onChange(next === true)}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className="text-xs leading-4 text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}
