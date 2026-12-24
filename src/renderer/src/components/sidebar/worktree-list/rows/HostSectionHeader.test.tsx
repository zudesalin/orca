// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import type { VirtualItem } from '@tanstack/react-virtual'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { HostHeaderRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { hostGroupTone } from '../../../../../../shared/sidebar-list/hosts/host-group-tone'
import type { RenderRow } from '../listing/render-row'
import { HostSectionHeader } from './HostSectionHeader'
import { renderHostSectionBackdrops } from './host-section-backdrops'
import type { WorktreeVirtualRowContext } from './virtual-row-dispatch'

afterEach(cleanup)

const baseRow: HostHeaderRow = {
  type: 'host-header',
  key: 'host:ssh:box',
  hostId: 'ssh:box',
  kind: 'ssh',
  label: 'Build box',
  detail: 'box.example',
  health: 'available',
  collapsed: false,
  count: 2
}

function renderHeader(row: HostHeaderRow, onToggle = vi.fn()): HTMLElement {
  const { container } = render(
    <TooltipProvider>
      <HostSectionHeader row={row} onToggle={onToggle} />
    </TooltipProvider>
  )
  return container
}

describe('HostSectionHeader', () => {
  it('renders the tinted host card header with host icon, title, detail and count', () => {
    const container = renderHeader(baseRow)
    const header = container.querySelector<HTMLElement>('[data-host-section-header="ssh:box"]')!
    expect(header.dataset.hostTone).toBe(hostGroupTone('ssh:box'))

    const button = header.querySelector<HTMLElement>('[role=button][aria-expanded]')!
    expect(button.className).toContain('host-project-header')
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.querySelector('.host-tone-title')?.textContent).toBe('Build box')
    expect(button.querySelector('.host-tone-detail')?.textContent).toBe('box.example')
    const count = button.querySelector<HTMLElement>('.host-tone-count')!
    expect(count.textContent).toBe('2')
    expect(count.getAttribute('aria-label')).toBe('2 workspaces')
    expect(button.querySelector('.host-tone-icon')).not.toBeNull()
  })

  it('marks a collapsed host card and rotates its chevron', () => {
    const container = renderHeader({ ...baseRow, collapsed: true })
    const button = container.querySelector<HTMLElement>('[role=button]')!
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('[data-host-card-collapsed]')).not.toBeNull()
    expect(button.querySelector('.host-tone-icon')?.className).toContain('-rotate-90')
    expect(container.querySelector('.host-tone-count')?.textContent).toBe('2')
  })

  it('toggles the host section from click, Enter and Space', () => {
    const onToggle = vi.fn()
    const container = renderHeader(baseRow, onToggle)
    const button = container.querySelector<HTMLElement>('[role=button]')!
    fireEvent.click(button)
    fireEvent.keyDown(button, { key: 'Enter' })
    fireEvent.keyDown(button, { key: ' ' })
    expect(onToggle).toHaveBeenCalledTimes(3)
  })
})

function virtualItem(index: number, start: number, size: number): VirtualItem {
  return { key: index, index, start, end: start + size, size, lane: 0 }
}

function hostRow(hostId: HostHeaderRow['hostId'], collapsed = false): HostHeaderRow {
  return { ...baseRow, key: `host:${hostId}`, hostId, collapsed }
}

function plainRow(key: string): RenderRow {
  return { type: 'header', key, label: key, count: 1, icon: { kind: 'project' } }
}

describe('renderHostSectionBackdrops', () => {
  const rows: RenderRow[] = [
    hostRow('ssh:box'),
    plainRow('a1'),
    plainRow('a2'),
    plainRow('a3'),
    hostRow('local'),
    plainRow('b1')
  ]
  const ctx = { renderRows: rows } as unknown as WorktreeVirtualRowContext

  it('spans the visible rows of an expanded host and closes only at the section end', () => {
    const partial = render(
      <>
        {renderHostSectionBackdrops(ctx, [
          virtualItem(0, 0, 32),
          virtualItem(1, 36, 28),
          virtualItem(2, 64, 28)
        ])}
      </>
    )
    const backdrop = partial.container.querySelector<HTMLElement>(
      '[data-host-section-backdrop="ssh:box"]'
    )!
    expect(backdrop.dataset.hostTone).toBe(hostGroupTone('ssh:box'))
    expect(backdrop.classList.contains('host-project-backdrop')).toBe(true)
    expect(backdrop.style.left).toBe('4px')
    expect(backdrop.style.right).toBe('4px')
    expect(backdrop.style.top).toBe('36px')
    expect(backdrop.style.height).toBe('56px')
    expect(backdrop.hasAttribute('data-host-section-end')).toBe(false)

    const full = render(
      <>
        {renderHostSectionBackdrops(ctx, [
          virtualItem(0, 0, 32),
          virtualItem(1, 36, 28),
          virtualItem(2, 64, 28),
          virtualItem(3, 92, 28),
          virtualItem(4, 132, 32),
          virtualItem(5, 168, 28)
        ])}
      </>
    )
    const showed = full.container.querySelector<HTMLElement>(
      '[data-host-section-backdrop="ssh:box"]'
    )!
    expect(showed.hasAttribute('data-host-section-end')).toBe(true)
    expect(showed.style.top).toBe('36px')
    expect(showed.style.height).toBe('84px')
    expect(full.container.querySelectorAll('[data-host-section-backdrop]')).toHaveLength(2)
    expect(
      full.container.querySelector<HTMLElement>('[data-host-section-backdrop="local"]')?.style.top
    ).toBe('168px')
  })

  it('skips collapsed hosts', () => {
    const collapsedCtx = {
      renderRows: [hostRow('ssh:box', true), plainRow('a1'), hostRow('local'), plainRow('b1')]
    } as unknown as WorktreeVirtualRowContext
    const rendered = render(
      <>
        {renderHostSectionBackdrops(collapsedCtx, [
          virtualItem(0, 0, 32),
          virtualItem(1, 36, 28),
          virtualItem(2, 132, 32),
          virtualItem(3, 168, 28)
        ])}
      </>
    )
    expect(rendered.container.querySelector('[data-host-section-backdrop="ssh:box"]')).toBeNull()
    expect(rendered.container.querySelector('[data-host-section-backdrop="local"]')).not.toBeNull()
  })
})
