// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  summarizeContextUsage,
  type NativeChatContextUsageSummary
} from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import {
  NativeChatContextUsageRing,
  type NativeChatContextUsageRingProps
} from './NativeChatContextUsageRing'

const usage: NativeChatContextUsageSummary = summarizeContextUsage({
  usedTokens: 159_600,
  windowTokens: 1_000_000,
  percentage: 15,
  estimated: true,
  categories: [{ name: 'Messages', tokens: 150_000 }]
})

let resizeObserver: typeof ResizeObserver

beforeEach(() => {
  resizeObserver = globalThis.ResizeObserver
  class StubResizeObserver implements ResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  vi.stubGlobal('ResizeObserver', StubResizeObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  globalThis.ResizeObserver = resizeObserver
})

function renderRing(compaction: Omit<NativeChatContextUsageRingProps['compaction'], 'onCompact'>): {
  onCompact: ReturnType<typeof vi.fn>
} {
  const onCompact = vi.fn()
  render(<NativeChatContextUsageRing usage={usage} compaction={{ ...compaction, onCompact }} />)
  return { onCompact }
}

function trigger(): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')!
}

async function openPopover(): Promise<void> {
  fireEvent.click(trigger())
  await waitFor(() => {
    expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
  })
}

it('opens the popover on a single click without compacting, and its button compacts once', async () => {
  const { onCompact } = renderRing({})
  await openPopover()
  expect(onCompact).not.toHaveBeenCalled()

  const button = screen.getByRole('button', { name: 'Compact context' })
  expect(button.hasAttribute('disabled')).toBe(false)
  expect(button.getAttribute('aria-describedby')).toBeTruthy()
  const hint = document.getElementById(button.getAttribute('aria-describedby')!)
  expect(hint?.textContent).toContain('Double-click the ring')

  fireEvent.click(button)
  expect(onCompact).toHaveBeenCalledTimes(1)
  expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
})

it('compacts once on a double-click of the ring, including the clicks the browser sends with it', async () => {
  const { onCompact } = renderRing({})
  const ring = trigger()
  fireEvent.click(ring, { detail: 1 })
  fireEvent.click(ring, { detail: 2 })
  fireEvent.doubleClick(ring, { detail: 2 })

  expect(onCompact).toHaveBeenCalledTimes(1)
  await waitFor(() => {
    expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
  })
})

it('still opens the popover when the pointer hovers the ring for the delay', async () => {
  vi.useFakeTimers()
  renderRing({})
  const wrapper = trigger().parentElement!
  fireEvent.pointerEnter(wrapper, { pointerType: 'mouse' })
  act(() => vi.advanceTimersByTime(200))
  expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
})

it('disables compaction while a compaction is running and shows its busy state', async () => {
  const { onCompact } = renderRing({ compacting: true })
  await openPopover()

  const button = screen.getByRole('button', { name: 'Compacting context…' })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(button.getAttribute('aria-busy')).toBe('true')
  fireEvent.click(button)
  fireEvent.doubleClick(trigger())
  expect(onCompact).not.toHaveBeenCalled()
})

it('disables compaction while a request is still going out', async () => {
  const { onCompact } = renderRing({ pending: true })
  await openPopover()

  const button = screen.getByRole('button', { name: 'Compacting context…' })
  expect(button.hasAttribute('disabled')).toBe(true)
  fireEvent.doubleClick(trigger())
  expect(onCompact).not.toHaveBeenCalled()
})

it('disables compaction with the reason when the session cannot compact', async () => {
  const { onCompact } = renderRing({
    unavailableReason: "This agent can't compact the conversation."
  })
  const ring = trigger()
  fireEvent.doubleClick(ring)

  await waitFor(() => {
    expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
  })
  const button = screen.getByRole('button', { name: 'Compact context' })
  expect(button.hasAttribute('disabled')).toBe(true)
  const hint = document.getElementById(button.getAttribute('aria-describedby')!)
  expect(hint?.textContent).toBe("This agent can't compact the conversation.")
  expect(onCompact).not.toHaveBeenCalled()
})
