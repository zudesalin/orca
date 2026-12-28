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

function renderRing(
  compaction: Omit<NativeChatContextUsageRingProps['compaction'], 'onCompact'>,
  autoCompact?: NativeChatContextUsageRingProps['autoCompact'],
  contextWindow?: NativeChatContextUsageRingProps['contextWindow']
): {
  onCompact: ReturnType<typeof vi.fn>
} {
  const onCompact = vi.fn()
  render(
    <NativeChatContextUsageRing
      usage={usage}
      compaction={{ ...compaction, onCompact }}
      autoCompact={autoCompact}
      contextWindow={contextWindow}
    />
  )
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

it('opens the threshold editor from the usage line and saves without compacting', async () => {
  const update = vi.fn(async () => {})
  const { onCompact } = renderRing(
    {},
    { thresholdPercent: 0, state: 'ready', supported: true, update }
  )
  await openPopover()
  const line = document.querySelector<HTMLButtonElement>('[data-native-chat-context-usage-line]')!
  expect(line.textContent).toBe('159.6k/1M (15%)')
  fireEvent.click(line)
  expect(document.querySelector('[data-native-chat-auto-compact-editor]')).not.toBeNull()
  expect(onCompact).not.toHaveBeenCalled()

  const input = screen.getByLabelText<HTMLInputElement>('Auto-compact threshold percentage')
  expect(input.value).toBe('80')
  fireEvent.change(input, { target: { value: '70' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(update).toHaveBeenCalledWith(70))
  await waitFor(() =>
    expect(document.querySelector('[data-native-chat-auto-compact-editor]')).toBeNull()
  )
  expect(onCompact).not.toHaveBeenCalled()
})

it('shows the current threshold, turns it off, and keeps double-click compaction working', async () => {
  const update = vi.fn(async () => {})
  const { onCompact } = renderRing(
    {},
    { thresholdPercent: 85, state: 'ready', supported: true, update }
  )
  fireEvent.doubleClick(trigger())
  await waitFor(() => {
    expect(document.querySelector('[data-slot="popover-content"]')).not.toBeNull()
  })
  expect(onCompact).toHaveBeenCalledTimes(1)
  const summary = document.querySelector<HTMLButtonElement>(
    '[data-native-chat-auto-compact-trigger]'
  )!
  expect(summary.textContent).toBe('At 85%')
  fireEvent.click(summary)
  expect(onCompact).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Turn off' }))
  await waitFor(() => expect(update).toHaveBeenCalledWith(0))
})

it('explains degradation for agents without compaction and older hosts', async () => {
  const update = vi.fn(async () => {})
  renderRing({}, { thresholdPercent: 80, state: 'ready', supported: false, update })
  await openPopover()
  expect(document.querySelector('[data-native-chat-auto-compact-unsupported]')?.textContent).toBe(
    "This agent can't compact the conversation, so the threshold won't run here."
  )
  cleanup()

  renderRing({}, { thresholdPercent: 0, state: 'unsupported', update })
  await openPopover()
  expect(
    document.querySelector<HTMLButtonElement>('[data-native-chat-auto-compact-trigger]')
      ?.textContent
  ).toBe('Update Orca on this host to change auto-compact.')
  expect(
    document.querySelector<HTMLButtonElement>('[data-native-chat-auto-compact-trigger]')?.disabled
  ).toBe(true)
})

it('edits and saves the context size without compacting', async () => {
  const update = vi.fn(async () => {})
  const { onCompact } = renderRing(
    {},
    { thresholdPercent: 0, state: 'ready', supported: true, update: vi.fn(async () => {}) },
    { overrideTokens: 0, modelWindowTokens: 1_000_000, state: 'ready', update }
  )
  await openPopover()
  const row = document.querySelector<HTMLButtonElement>(
    '[data-native-chat-context-window-trigger]'
  )!
  expect(row.textContent).toBe('Auto (1M)')
  fireEvent.click(row)
  const editor = document.querySelector<HTMLFormElement>(
    '[data-native-chat-context-window-editor]'
  )!
  expect(editor).not.toBeNull()
  expect(document.querySelector('[data-native-chat-auto-compact-editor]')).toBeNull()
  const input = screen.getByLabelText<HTMLInputElement>('Context window size in tokens')
  expect(input.value).toBe('1000000')
  fireEvent.change(input, { target: { value: '200000' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(update).toHaveBeenCalledWith(200_000))
  await waitFor(() =>
    expect(document.querySelector('[data-native-chat-context-window-editor]')).toBeNull()
  )
  expect(onCompact).not.toHaveBeenCalled()
})

it('shows an override, warns above the model window, and resets to the model default', async () => {
  const update = vi.fn(async () => {})
  const { onCompact } = renderRing({}, undefined, {
    overrideTokens: 2_000_000,
    modelWindowTokens: 1_000_000,
    state: 'ready',
    update
  })
  await openPopover()
  const row = document.querySelector<HTMLButtonElement>(
    '[data-native-chat-context-window-trigger]'
  )!
  expect(row.textContent).toBe('2M')
  fireEvent.click(row)
  const warning = document.querySelector('[data-native-chat-context-window-warning]')
  expect(warning?.textContent).toContain("Larger than this model's 1M window")
  expect(screen.getByLabelText<HTMLInputElement>('Context window size in tokens').value).toBe(
    '2000000'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Use model default' }))
  await waitFor(() => expect(update).toHaveBeenCalledWith(0))
  await waitFor(() =>
    expect(document.querySelector('[data-native-chat-context-window-editor]')).toBeNull()
  )
  expect(onCompact).not.toHaveBeenCalled()
})

it('rejects an invalid context size and disables the row on unsupported hosts', async () => {
  const update = vi.fn(async () => {})
  renderRing({}, undefined, {
    overrideTokens: 0,
    modelWindowTokens: 1_000_000,
    state: 'ready',
    update
  })
  await openPopover()
  fireEvent.click(
    document.querySelector<HTMLButtonElement>('[data-native-chat-context-window-trigger]')!
  )
  const input = screen.getByLabelText<HTMLInputElement>('Context window size in tokens')
  fireEvent.change(input, { target: { value: '999' } })
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(
    document.querySelector<HTMLButtonElement>('[data-native-chat-context-window-save]')?.disabled
  ).toBe(true)
  fireEvent.submit(
    document.querySelector<HTMLFormElement>('[data-native-chat-context-window-editor]')!
  )
  expect(update).not.toHaveBeenCalled()
  cleanup()

  const unsupportedUpdate = vi.fn(async () => {})
  renderRing({}, undefined, {
    overrideTokens: 0,
    modelWindowTokens: 1_000_000,
    state: 'unsupported',
    update: unsupportedUpdate
  })
  await openPopover()
  const row = document.querySelector<HTMLButtonElement>(
    '[data-native-chat-context-window-trigger]'
  )!
  expect(row.textContent).toBe('Update Orca on this host to change context size.')
  expect(row.disabled).toBe(true)
})

it('switches between the threshold and context-size editors and keeps double-click compaction', async () => {
  const updateThreshold = vi.fn(async () => {})
  const updateWindow = vi.fn(async () => {})
  const { onCompact } = renderRing(
    {},
    { thresholdPercent: 80, state: 'ready', supported: true, update: updateThreshold },
    { overrideTokens: 0, modelWindowTokens: 1_000_000, state: 'ready', update: updateWindow }
  )
  await openPopover()
  fireEvent.click(
    document.querySelector<HTMLButtonElement>('[data-native-chat-context-window-trigger]')!
  )
  expect(document.querySelector('[data-native-chat-context-window-editor]')).not.toBeNull()
  fireEvent.click(
    document.querySelector<HTMLButtonElement>('[data-native-chat-auto-compact-trigger]')!
  )
  expect(document.querySelector('[data-native-chat-auto-compact-editor]')).not.toBeNull()
  expect(document.querySelector('[data-native-chat-context-window-editor]')).toBeNull()

  fireEvent.doubleClick(trigger())
  expect(onCompact).toHaveBeenCalledTimes(1)
  expect(updateThreshold).not.toHaveBeenCalled()
  expect(updateWindow).not.toHaveBeenCalled()
})
