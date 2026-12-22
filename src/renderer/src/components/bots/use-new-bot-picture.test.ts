// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { mascotAvatar, PICKABLE_BOT_MASCOT_IDS } from '../../../../shared/bot-avatar'
import { useNewBotPicture } from './use-new-bot-picture'

const shared = { color: '#f4c4cf', outfit: 'tie' as const }

describe('a new bot from a shared mascot', () => {
  it('opens on a current portrait, leaving a retired mascot and its look behind', () => {
    const { result } = renderHook(() =>
      useNewBotPicture({ colors: true, outfits: true }, 'H1', undefined, shared)
    )
    expect(PICKABLE_BOT_MASCOT_IDS.map(mascotAvatar)).toContain(result.current.avatar)
    expect(result.current.avatarColor).toBeUndefined()
    expect(result.current.avatarOutfit).toBeUndefined()
  })
})

describe('unsaved-picture tracking', () => {
  it('marks any picture change dirty, until reset, so leaving confirms the discard', () => {
    const { result } = renderHook(() => useNewBotPicture({ colors: true, outfits: true }))
    expect(result.current.dirty).toBe(false)
    act(() => result.current.onUpload('cGln', -1))
    expect(result.current.dirty).toBe(true)
    act(() => result.current.reset())
    expect(result.current.dirty).toBe(false)
    act(() => result.current.descriptionDraft.onChange('a fox in a scarf'))
    expect(result.current.dirty).toBe(true)
  })
})
