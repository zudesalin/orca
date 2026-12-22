// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  BotAvatarStatusBadge,
  botAvatarBadgeCutout,
  type BotAvatarBadgeState
} from './bot-avatar-status-badge'

afterEach(cleanup)

function renderBadge(state: BotAvatarBadgeState): HTMLElement {
  const { container } = render(
    <TooltipProvider>
      <BotAvatarStatusBadge {...state} />
    </TooltipProvider>
  )
  return container
}

describe('BotAvatarStatusBadge completion mark', () => {
  it('shows the unread dot for a quiet finished bot and hides it once read', () => {
    const finished = { status: 'done', sleeping: false, unread: true } satisfies BotAvatarBadgeState
    const { container, rerender } = render(
      <TooltipProvider>
        <BotAvatarStatusBadge {...finished} />
      </TooltipProvider>
    )
    expect(container.querySelector('[data-bot-completion-mark]')).not.toBeNull()
    expect(container.textContent).toBe('Unread')

    // Entering the bot clears its unread flag.
    rerender(
      <TooltipProvider>
        <BotAvatarStatusBadge {...finished} unread={false} />
      </TooltipProvider>
    )
    expect(container.querySelector('[data-bot-completion-mark]')).toBeNull()

    // A later completion raises it again.
    rerender(
      <TooltipProvider>
        <BotAvatarStatusBadge {...finished} unread />
      </TooltipProvider>
    )
    expect(container.querySelector('[data-bot-completion-mark]')).not.toBeNull()
  })

  it('keeps existing working and attention marks ahead of the completion dot', () => {
    for (const status of [
      'working',
      'permission',
      'monitoring',
      'failed',
      'unconfirmed'
    ] as const) {
      const container = renderBadge({ status, sleeping: false, unread: true })
      expect(container.querySelector('[data-bot-completion-mark]')).toBeNull()
      expect(container.querySelector('[data-worktree-card-status-slot]')).not.toBeNull()
      cleanup()
    }
  })

  it('shows the dot for a null status and for a sleeping quiet bot, without a second glyph', () => {
    const container = renderBadge({ status: null, sleeping: false, unread: true })
    expect(container.querySelector('[data-bot-completion-mark]')).not.toBeNull()
    cleanup()

    const sleeping = {
      status: 'active',
      sleeping: true,
      unread: true
    } satisfies BotAvatarBadgeState
    const sleepingContainer = renderBadge(sleeping)
    expect(sleepingContainer.querySelector('[data-bot-completion-mark]')).not.toBeNull()
    expect(sleepingContainer.querySelector('.lucide-moon')).toBeNull()
    expect(botAvatarBadgeCutout(sleeping)?.maskImage).toContain('transparent 6px')
    cleanup()

    expect(
      botAvatarBadgeCutout({ status: 'active', sleeping: true, unread: false })?.maskImage
    ).toContain('transparent 8px')
  })

  it('keeps the usage-limit stop badge ahead of an unread completion', () => {
    const container = renderBadge({
      status: 'active',
      sleeping: false,
      unread: true,
      stopTip: { title: 'Usage limit reached', detail: 'Resumes Mon, Nov 30, 8:13 PM' }
    })
    expect(container.querySelector('[data-bot-completion-mark]')).toBeNull()
    expect(container.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain(
      'Usage limit reached'
    )
  })
})

describe('BotAvatarStatusBadge in-progress count', () => {
  it('shows how many works are in progress and replaces the bare working spinner', () => {
    for (const status of ['working', 'monitoring', 'active', null] as const) {
      const container = renderBadge({ status, sleeping: false, working: 3 })
      const count = container.querySelector('[data-bot-working-count]')
      expect(count?.getAttribute('data-bot-working-count')).toBe('3')
      expect(count?.textContent).toBe('3')
      expect(container.querySelector('.sr-only')?.textContent).toBe('3 working')
      // Bare status glyphs give way to the count disc; the cutout grows for the 14px disc.
      expect(container.querySelector('[data-agent-spinner]')).toBeNull()
      expect(container.querySelector('.lucide-activity')).toBeNull()
      expect(botAvatarBadgeCutout({ status, sleeping: false, working: 3 })?.maskImage).toContain(
        'transparent 10px'
      )
      cleanup()
    }
  })

  it('caps the visible count at 99+', () => {
    const container = renderBadge({ status: 'working', sleeping: false, working: 120 })
    expect(container.querySelector('[data-bot-working-count]')?.textContent).toBe('99+')
    expect(container.querySelector('.sr-only')?.textContent).toBe('120 working')
  })

  it('lets running work outrank the completion dot until it settles', () => {
    const running = {
      status: 'active',
      sleeping: false,
      unread: true,
      working: 2
    } satisfies BotAvatarBadgeState
    const { container, rerender } = render(
      <TooltipProvider>
        <BotAvatarStatusBadge {...running} />
      </TooltipProvider>
    )
    expect(container.querySelector('[data-bot-completion-mark]')).toBeNull()
    expect(container.querySelector('[data-bot-working-count]')).not.toBeNull()

    // The turn ends: the count goes away and the finished result's dot takes its place.
    rerender(
      <TooltipProvider>
        <BotAvatarStatusBadge {...running} working={0} unread />
      </TooltipProvider>
    )
    expect(container.querySelector('[data-bot-working-count]')).toBeNull()
    expect(container.querySelector('[data-bot-completion-mark]')).not.toBeNull()
  })

  it('keeps exception states and the usage-limit stop ahead of the count', () => {
    for (const status of ['permission', 'failed', 'unconfirmed', 'inactive'] as const) {
      const container = renderBadge({ status, sleeping: false, working: 2 })
      expect(container.querySelector('[data-bot-working-count]')).toBeNull()
      expect(container.querySelector('[data-worktree-card-status-slot]')).not.toBeNull()
      cleanup()
    }
    const stopped = renderBadge({
      status: 'working',
      sleeping: false,
      working: 2,
      stopTip: { title: 'Usage limit reached', detail: 'Resumes Mon, Nov 30, 8:13 PM' }
    })
    expect(stopped.querySelector('[data-bot-working-count]')).toBeNull()
    expect(stopped.querySelector('[role="img"]')?.getAttribute('aria-label')).toContain(
      'Usage limit reached'
    )
  })
})
