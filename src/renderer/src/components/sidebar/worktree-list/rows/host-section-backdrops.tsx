import React from 'react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { hostGroupTone } from '../../../../../../shared/sidebar-list/hosts/host-group-tone'
import type { WorktreeVirtualRowContext } from './virtual-row-dispatch'

/** One tinted backdrop per visible expanded host section, behind its body rows only. */
export function renderHostSectionBackdrops(
  ctx: WorktreeVirtualRowContext,
  virtualItems: readonly VirtualItem[]
): React.JSX.Element[] | null {
  if (virtualItems.length === 0) {
    return null
  }
  const backdrops: React.JSX.Element[] = []
  for (const vItem of virtualItems) {
    const row = ctx.renderRows[vItem.index]
    if (!row || row.type !== 'host-header' || row.collapsed) {
      continue
    }
    let sectionEnd = vItem.index + 1
    while (sectionEnd < ctx.renderRows.length) {
      const next = ctx.renderRows[sectionEnd]
      if (!next || next.type === 'host-header') {
        break
      }
      sectionEnd++
    }
    let first: VirtualItem | null = null
    let last: VirtualItem | null = null
    for (const candidate of virtualItems) {
      if (candidate.index <= vItem.index) {
        continue
      }
      if (candidate.index >= sectionEnd) {
        break
      }
      if (!first) {
        first = candidate
      }
      last = candidate
    }
    if (!first || !last) {
      continue
    }
    const ends = last.index >= sectionEnd - 1
    backdrops.push(
      <div
        key={`host-backdrop:${row.hostId}`}
        aria-hidden="true"
        data-host-section-backdrop={row.hostId}
        data-host-tone={hostGroupTone(row.hostId)}
        data-host-section-end={ends ? '' : undefined}
        className="host-project-backdrop"
        style={{ left: 4, right: 4, top: first.start, height: Math.max(0, last.end - first.start) }}
      />
    )
  }
  return backdrops.length > 0 ? backdrops : null
}
