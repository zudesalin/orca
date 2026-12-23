// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  closeHandToBot,
  openHandToBot,
  openWorkerHandToBot,
  useHandToBotRequest
} from './hand-to-bot-open'

const worktree = { id: 'orca::/tmp/fix', displayName: 'fix' } as Worktree

describe('hand-to-bot requests', () => {
  it('publishes a worker hand-off with its dispatch details and clears it on close', () => {
    const { result } = renderHook(() => useHandToBotRequest())
    act(() => {
      openWorkerHandToBot(worktree, {
        dispatchId: 'dispatch-1',
        title: 'Fix login redirect',
        branch: 'fix/login',
        state: 'working'
      })
    })
    expect(result.current).toMatchObject({
      worktree,
      worker: { dispatchId: 'dispatch-1', title: 'Fix login redirect', branch: 'fix/login' }
    })
    act(() => closeHandToBot())
    expect(result.current).toBeNull()
  })

  it('keeps the workspace-only request when no worker is passed', () => {
    const { result } = renderHook(() => useHandToBotRequest())
    act(() => openHandToBot(worktree))
    expect(result.current).toEqual({ worktree, key: expect.any(Number) })
    expect(result.current?.worker).toBeUndefined()
    act(() => closeHandToBot())
  })
})
