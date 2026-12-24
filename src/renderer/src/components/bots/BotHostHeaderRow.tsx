import React from 'react'
import { ChevronDown, Server } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { BotHostHeaderRow } from '../../../../shared/bots/bot-host-groups'

/** A Bots host section heading: tinted card top with chevron, host icon, name and bot count. */
export function BotHostHeaderRow({
  row,
  label,
  detail,
  detailIsWarning = false,
  onToggle
}: {
  row: BotHostHeaderRow
  label: string
  detail: string | null
  detailIsWarning?: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className="bot-host-card-header"
      data-host-tone={row.tone}
      data-bot-host-card="header"
      data-bot-host-card-position={row.cardPosition}
      data-bot-host-header={row.hostGroupId}
      data-bot-host-collapsed={row.collapsed ? '' : undefined}
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={!row.collapsed}
        aria-label={t('bots.hosts.toggle', 'Toggle {{host}}', { host: label })}
        className="bot-host-header-button"
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onToggle()
          }
        }}
      >
        <ChevronDown className="bot-host-chevron size-3 shrink-0" aria-hidden="true" />
        <Server className="host-tone-icon size-3.5 shrink-0" aria-hidden="true" />
        <span className="host-tone-title">{label}</span>
        {detail ? (
          <span
            className={detailIsWarning ? 'host-tone-detail text-destructive' : 'host-tone-detail'}
          >
            {detail}
          </span>
        ) : null}
        <span
          className="host-tone-count"
          aria-label={t('bots.hosts.count', '{{count}} bots', {
            count: row.count,
            defaultValue_one: '{{count}} bot'
          })}
        >
          {row.count}
        </span>
      </div>
    </div>
  )
}
