import React, { useRef } from 'react'
import type { HostGroupTone } from '../../../../shared/sidebar-list/hosts/host-group-tone'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

export type HostGroupTabItem = {
  id: string | null
  label: string
  detail?: string
  tone?: HostGroupTone
}

/** Horizontal host switcher shared by Bots and Projects; id null is the All tab. */
export function HostGroupTabs({
  items,
  selectedId,
  onSelect,
  ariaLabel,
  className
}: {
  items: readonly HostGroupTabItem[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  ariaLabel?: string
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const listRef = useRef<HTMLDivElement>(null)

  const focusAndSelect = (index: number): void => {
    const tab = listRef.current?.querySelectorAll<HTMLButtonElement>('[role=tab]')[index]
    if (!tab) {
      return
    }
    tab.focus()
    onSelect(items[index]?.id ?? null)
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (items.length === 0) {
      return
    }
    const tabs = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role=tab]') ?? []
    )
    const current = tabs.indexOf(document.activeElement as HTMLButtonElement)
    let next: number | null = null
    if (event.key === 'ArrowRight') {
      next = (current + 1) % tabs.length
    } else if (event.key === 'ArrowLeft') {
      next = (current - 1 + tabs.length) % tabs.length
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = tabs.length - 1
    }
    if (next === null) {
      return
    }
    event.preventDefault()
    focusAndSelect(next)
  }

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel ?? t('hostGroups.filterByHost', 'Filter by host')}
      className={cn('host-group-tabs', className)}
      onKeyDown={handleKeyDown}
    >
      {items.map((item) => {
        const selected = item.id === selectedId
        return (
          <button
            key={item.id ?? 'all'}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            data-host-tab={item.id ?? 'all'}
            data-host-tone={item.tone}
            data-selected={selected ? '' : undefined}
            title={item.detail ? `${item.label} — ${item.detail}` : item.label}
            className="host-group-tab"
            onClick={() => onSelect(item.id)}
          >
            {item.tone ? <span className="host-group-tab-dot" aria-hidden="true" /> : null}
            <span className="host-group-tab-label">{item.label}</span>
          </button>
        )
      })}
    </div>
  )
}
