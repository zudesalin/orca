// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HostGroupTabs, type HostGroupTabItem } from './HostGroupTabs'

afterEach(cleanup)

const items: HostGroupTabItem[] = [
  { id: null, label: 'All' },
  { id: 'local', label: 'Local', detail: 'This computer', tone: 'blue' },
  { id: 'ssh:202', label: '202 server', detail: '42.1.2.3', tone: 'green' }
]

function renderTabs(selectedId: string | null, onSelect = vi.fn()) {
  const view = render(
    <HostGroupTabs
      items={items}
      selectedId={selectedId}
      onSelect={onSelect}
      ariaLabel="Filter by host"
    />
  )
  return { ...view, onSelect }
}

describe('HostGroupTabs', () => {
  it('renders an accessible tablist with All plus one toned tab per host', () => {
    renderTabs(null)
    expect(screen.getByRole('tablist', { name: 'Filter by host' })).toBeTruthy()
    const tabs = screen.getAllByRole('tab')
    expect(tabs.map((tab) => tab.textContent)).toEqual(['All', 'Local', '202 server'])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('false')
    expect(tabs[1]?.getAttribute('data-host-tone')).toBe('blue')
    expect(tabs[2]?.getAttribute('data-host-tone')).toBe('green')
    expect(tabs[2]?.getAttribute('title')).toBe('202 server — 42.1.2.3')
    expect(tabs[0]?.querySelector('.host-group-tab-dot')).toBeNull()
    expect(tabs[1]?.querySelector('.host-group-tab-dot')).not.toBeNull()
    expect(tabs[0]?.tabIndex).toBe(0)
    expect(tabs[1]?.tabIndex).toBe(-1)
  })

  it('marks the selected host tab and reports clicks by host id or null for All', () => {
    const { onSelect } = renderTabs('local')
    const tabs = screen.getAllByRole('tab')
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true')
    expect(tabs[1]?.hasAttribute('data-selected')).toBe(true)
    expect(tabs[1]?.tabIndex).toBe(0)
    expect(tabs[2]?.hasAttribute('data-selected')).toBe(false)
    fireEvent.click(tabs[2]!)
    expect(onSelect).toHaveBeenLastCalledWith('ssh:202')
    fireEvent.click(tabs[0]!)
    expect(onSelect).toHaveBeenLastCalledWith(null)
  })

  it('moves focus and selection with arrow, Home and End keys', () => {
    const { onSelect } = renderTabs(null)
    const tabs = screen.getAllByRole('tab')
    const list = screen.getByRole('tablist')
    tabs[0]!.focus()

    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(onSelect).toHaveBeenLastCalledWith('local')
    expect(document.activeElement).toBe(tabs[1])

    fireEvent.keyDown(list, { key: 'ArrowLeft' })
    expect(onSelect).toHaveBeenLastCalledWith(null)
    expect(document.activeElement).toBe(tabs[0])

    fireEvent.keyDown(list, { key: 'ArrowLeft' })
    expect(onSelect).toHaveBeenLastCalledWith('ssh:202')
    expect(document.activeElement).toBe(tabs[2])

    fireEvent.keyDown(list, { key: 'Home' })
    expect(onSelect).toHaveBeenLastCalledWith(null)
    expect(document.activeElement).toBe(tabs[0])

    fireEvent.keyDown(list, { key: 'End' })
    expect(onSelect).toHaveBeenLastCalledWith('ssh:202')
    expect(document.activeElement).toBe(tabs[2])

    expect(onSelect).toHaveBeenCalledTimes(5)
  })
})
