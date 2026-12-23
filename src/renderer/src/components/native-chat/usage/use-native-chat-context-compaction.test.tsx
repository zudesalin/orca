// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { useNativeChatContextCompaction } from './use-native-chat-context-compaction'

afterEach(cleanup)

function transport(
  overrides: Partial<NativeChatStructuredComposerTransport> = {}
): NativeChatStructuredComposerTransport {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only the transport fields supplied here.
  return {
    conversationCommands: ['clear', 'compact'],
    dispatchCommand: vi.fn(async () => ({ handled: true, accepted: true, error: null })),
    onError: vi.fn(),
    onSubmitted: vi.fn(),
    ...overrides
  } as unknown as NativeChatStructuredComposerTransport
}

it('dispatches the existing /compact command once and ignores a second trigger while it is out', async () => {
  let resolveCommand: (outcome: {
    handled: boolean
    accepted: boolean
    error: string | null
  }) => void = () => {}
  const dispatchCommand = vi.fn(
    () =>
      new Promise<{ handled: boolean; accepted: boolean; error: string | null }>((resolve) => {
        resolveCommand = resolve
      })
  )
  const base = transport({ dispatchCommand })
  const { result } = renderHook(() => useNativeChatContextCompaction(base, 'claude'))
  expect(result.current.unavailableReason).toBeNull()

  act(() => {
    result.current.onCompact()
    result.current.onCompact()
  })
  expect(dispatchCommand).toHaveBeenCalledTimes(1)
  expect(dispatchCommand).toHaveBeenCalledWith('/compact')
  expect(base.onSubmitted).toHaveBeenCalledTimes(1)
  expect(result.current.pending).toBe(true)

  await act(async () => {
    resolveCommand({ handled: true, accepted: true, error: null })
    await Promise.resolve()
  })
  expect(result.current.pending).toBe(false)
  expect(base.onError).toHaveBeenCalledWith(null, undefined)
})

it('disables compaction when there is no active session', () => {
  const { result } = renderHook(() => useNativeChatContextCompaction(undefined, 'claude'))
  expect(result.current.unavailableReason).toBe('No active chat session to compact.')
  act(() => result.current.onCompact())
  expect(result.current.unavailableReason).not.toBeNull()
})

it('shows the session-starting notice while the chat is still pending', () => {
  const base = transport({
    sessionPending: true,
    sessionPendingNotice: 'Claude chat is still opening.'
  })
  const { result } = renderHook(() => useNativeChatContextCompaction(base, 'claude'))
  expect(result.current.unavailableReason).toBe('Claude chat is still opening.')
  act(() => result.current.onCompact())
  expect(base.dispatchCommand).not.toHaveBeenCalled()
})

it('disables compaction when the host does not offer compact', () => {
  const base = transport({ conversationCommands: ['clear'] })
  const { result } = renderHook(() => useNativeChatContextCompaction(base, 'claude'))
  expect(result.current.unavailableReason).toBe("This agent can't compact the conversation.")
  act(() => result.current.onCompact())
  expect(base.dispatchCommand).not.toHaveBeenCalled()
})

it('disables compaction while a host hold or outgoing send blocks it', () => {
  const held = transport({ sendBlockedReason: 'Clearing this chat…' })
  const heldHook = renderHook(() => useNativeChatContextCompaction(held, 'claude'))
  expect(heldHook.result.current.unavailableReason).toBe('Clearing this chat…')
  act(() => heldHook.result.current.onCompact())
  expect(held.dispatchCommand).not.toHaveBeenCalled()
  heldHook.unmount()

  const sending = transport({ sendOut: true })
  const sendingHook = renderHook(() => useNativeChatContextCompaction(sending, 'claude'))
  expect(sendingHook.result.current.unavailableReason).toBe(
    'Wait for the current message to finish sending, then compact.'
  )
  act(() => sendingHook.result.current.onCompact())
  expect(sending.dispatchCommand).not.toHaveBeenCalled()
})

it('surfaces the host compaction state and refuses to trigger again while compacting', () => {
  const base = transport({ contextCompacting: true })
  const { result } = renderHook(() => useNativeChatContextCompaction(base, 'claude'))
  expect(result.current.compacting).toBe(true)
  act(() => result.current.onCompact())
  expect(base.dispatchCommand).not.toHaveBeenCalled()
})

it('reports refused and failed compactions through the existing composer error surface', async () => {
  const refused = transport({
    dispatchCommand: vi.fn(async () => ({
      handled: true,
      accepted: false,
      error: 'Claude is still working. Run /compact when it finishes.',
      refusedWhile: 'working' as const
    }))
  })
  const refusedHook = renderHook(() => useNativeChatContextCompaction(refused, 'claude'))
  await act(async () => {
    refusedHook.result.current.onCompact()
    await Promise.resolve()
  })
  expect(refused.onError).toHaveBeenCalledWith(
    'Claude is still working. Run /compact when it finishes.',
    { refusedWhile: 'working' }
  )
  refusedHook.unmount()

  const failed = transport({
    dispatchCommand: vi.fn(async () => {
      throw new Error('host unreachable')
    })
  })
  const failedHook = renderHook(() => useNativeChatContextCompaction(failed, 'claude'))
  await act(async () => {
    failedHook.result.current.onCompact()
    await Promise.resolve()
  })
  expect(failed.onError).toHaveBeenCalledWith(expect.any(String), {
    errorText: 'host unreachable'
  })

  const unhandled = transport({
    dispatchCommand: vi.fn(async () => ({ handled: false, accepted: false, error: null }))
  })
  const unhandledHook = renderHook(() => useNativeChatContextCompaction(unhandled, 'claude'))
  await act(async () => {
    unhandledHook.result.current.onCompact()
    await Promise.resolve()
  })
  expect(unhandled.onError).toHaveBeenCalledWith("This agent can't compact the conversation.")
})
