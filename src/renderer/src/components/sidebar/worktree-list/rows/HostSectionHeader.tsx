import React from 'react'
import { AlertTriangle, ChevronDown, Server, ServerOff } from 'lucide-react'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { translateHostDisplayLabel } from '../../../../runtime/hosts/display/execution-host-label'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { HostSectionHeaderMenu } from './HostSectionHeaderMenu'
import { stopRepoHeaderMenuEvent } from './header-event-guards'
import { getHostHeaderDetail } from './host-header-detail'
import { hostGroupTone } from '../../../../../../shared/sidebar-list/hosts/host-group-tone'
import { getVmStateLabel, VmStateIcon } from '../../workspace-card/surface/WorktreeCardVmStateBadge'

function SectionMetricsBadge({ count }: { count: number }): React.JSX.Element {
  const t = useTranslate()
  const totalLabel = t(
    'auto.components.sidebar.HostSectionHeader.workspaceCount',
    '{{count}} workspaces',
    { count, defaultValue_one: '{{count}} workspace' }
  )

  return (
    <span className="host-tone-count" aria-label={totalLabel}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex h-full items-center justify-center px-1.5">{count}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>
          {totalLabel}
        </TooltipContent>
      </Tooltip>
    </span>
  )
}

function HostHeaderHealthIcon({
  health
}: {
  health: HostHeaderRow['health']
}): React.JSX.Element | null {
  // Why: only surface states needing attention; healthy is the silent default.
  if (health === 'connecting') {
    return (
      <span className="inline-flex shrink-0 text-muted-foreground">
        <LoadingSpinner className="size-3" />
      </span>
    )
  }
  if (health === 'blocked' || health === 'error') {
    return <AlertTriangle className="size-3 shrink-0 text-destructive" />
  }
  return null
}

/** A VM host's server glyph with its lifecycle as a corner badge, like an avatar's status dot. */
function VmHostIcon({
  state,
  muted
}: {
  state: NonNullable<HostHeaderRow['vmState']>
  muted: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const label = getVmStateLabel(state, t)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          className="relative inline-flex size-3.5 shrink-0"
          data-host-header-vm-state={state}
          aria-label={label}
          role="img"
        >
          <Server
            className={cn('size-3.5', muted ? 'text-muted-foreground/80' : 'host-tone-icon')}
          />
          {/* The ring in the sidebar color cuts the badge out of the glyph so it reads at 8px. */}
          <span className="absolute -right-1 -bottom-1 inline-flex size-2.5 items-center justify-center rounded-full bg-worktree-sidebar ring-1 ring-worktree-sidebar">
            <VmStateIcon state={state} sizeClassName="size-2" />
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" sideOffset={6}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function HostSectionHeader({
  row,
  onToggle,
  onDragPointerDown,
  dragging
}: {
  row: HostHeaderRow
  onToggle: () => void
  onDragPointerDown?: (event: React.PointerEvent<HTMLElement>) => void
  dragging?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const isBlocked = row.health === 'blocked'
  const isDisconnected = row.health === 'disconnected'
  // A suspended VM is asleep on purpose: muted like disconnected, but never an error.
  const isSuspended = row.health === 'suspended'
  const detail = getHostHeaderDetail(row, t)
  return (
    <div
      className="px-1 pt-1"
      data-host-section-header={row.hostId}
      data-host-tone={hostGroupTone(row.hostId)}
    >
      {/* Why: outlined card + server glyph marks hosts as machines, not mere groups. */}
      <div
        role="button"
        tabIndex={0}
        data-host-header-drag-id={row.hostId}
        data-host-card-collapsed={row.collapsed ? '' : undefined}
        aria-expanded={!row.collapsed}
        className={cn(
          'host-project-header group/host-header flex h-8 w-full cursor-pointer items-center gap-1.5 px-2 text-left transition-colors',
          onDragPointerDown && 'select-none',
          isBlocked && 'border-destructive/50',
          isDisconnected || isSuspended
            ? 'text-muted-foreground'
            : 'text-worktree-sidebar-foreground',
          dragging && 'pointer-events-none opacity-0'
        )}
        onPointerDown={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-host-drag-handle]')) {
            onDragPointerDown?.(event)
          }
        }}
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onToggle()
          }
        }}
      >
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'host-tone-icon size-3 shrink-0 transition-transform',
            row.collapsed && '-rotate-90'
          )}
        />
        <span
          data-host-drag-handle=""
          className={cn(
            'inline-flex shrink-0',
            onDragPointerDown && 'cursor-grab active:cursor-grabbing'
          )}
        >
          {row.vmState ? (
            <VmHostIcon state={row.vmState} muted={isSuspended} />
          ) : isDisconnected ? (
            <ServerOff className="host-tone-icon size-3.5 shrink-0 opacity-80 forced-colors:opacity-100" />
          ) : (
            <Server className="host-tone-icon size-3.5 shrink-0" />
          )}
        </span>
        {row.vmState ? null : <HostHeaderHealthIcon health={row.health} />}
        {/* Why: badge hugs the label (like repo headers) instead of floating by the hover controls. */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="host-tone-title">{translateHostDisplayLabel(row)}</span>
          {detail ? (
            <span className={cn('host-tone-detail', detail.isWarning && 'text-destructive')}>
              {detail.text}
            </span>
          ) : null}
          <SectionMetricsBadge count={row.count} />
        </div>
        {/* Why: menu and dialog portals still bubble React events here; keep them from toggling or dragging the row. */}
        <span
          data-host-header-action=""
          className="flex shrink-0 items-center"
          onPointerDown={stopRepoHeaderMenuEvent}
          onMouseDown={stopRepoHeaderMenuEvent}
          onPointerUp={stopRepoHeaderMenuEvent}
          onMouseUp={stopRepoHeaderMenuEvent}
          onClick={stopRepoHeaderMenuEvent}
          onKeyDown={stopRepoHeaderMenuEvent}
        >
          <HostSectionHeaderMenu row={row} />
        </span>
      </div>
    </div>
  )
}
