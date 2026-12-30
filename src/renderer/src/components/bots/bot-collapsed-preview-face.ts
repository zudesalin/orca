import type { BotHostDown } from '@/lib/bot-host-views'
import { cn } from '@/lib/class-names'
import type { Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import {
  botPreviewSignal,
  type BotPreviewFacts
} from '../../../../shared/bots/sidebar/bot-collapsed-preview'
import { botHostDownText } from './sidebar/rows/BotRowActivityLine'

export type BotPreviewFaceFacts = BotPreviewFacts & { bot: Bot; hostDown: BotHostDown }
export type BotPreviewFaceRing = 'attention' | 'working' | null

export function botPreviewFaceRing(fact: BotPreviewFaceFacts): BotPreviewFaceRing {
  if (botPreviewSignal(fact) === 'attention') {
    return 'attention'
  }
  // A down host's status is its last known one, so it must not spin.
  return !fact.hostDown && (fact.status === 'working' || fact.status === 'monitoring')
    ? 'working'
    : null
}

export function botPreviewLabel(fact: BotPreviewFaceFacts, t: Translate): string {
  const ring = botPreviewFaceRing(fact)
  const running = ring === 'working'
  const attention = ring === 'attention'
  const completion = fact.unread && !fact.hostDown && !running && !attention
  const status = fact.hostDown
    ? botHostDownText(t, fact.hostDown)
    : attention
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : running && fact.working > 0
        ? t('bots.panel.working', '{{count}} working', { count: fact.working })
        : running
          ? t('sidebar.cardSlot.working', 'Working')
          : fact.paused
            ? t('bots.row.paused', 'Paused')
            : completion
              ? t('bots.completed', 'Completed')
              : t('bots.row.idle', 'Idle')
  const working =
    attention && fact.working > 0 && !fact.hostDown
      ? t('bots.panel.working', '{{count}} working', { count: fact.working })
      : null
  return [fact.bot.name, status, working].filter(Boolean).join(' · ')
}

export function botPreviewFaceClassName(
  fact: BotPreviewFaceFacts,
  ring: BotPreviewFaceRing,
  isCurrent: boolean
): string {
  return cn(
    FACE_CLASS_NAME,
    fact.hostDown ? 'opacity-60' : null,
    ring === 'attention' || ring === 'working'
      ? cn(
          ring === 'attention' ? ATTENTION_RING_CLASS_NAME : RING_GAP_CLASS_NAME,
          isCurrent
            ? 'after:[--gap:var(--color-sidebar-foreground)]'
            : 'after:[--gap:var(--color-worktree-sidebar)]'
        )
      : isCurrent
        ? 'ring-sidebar-foreground'
        : 'ring-sidebar hover:ring-sidebar-ring'
  )
}

// Each face is its own target, spread apart and still under the pointer; the header around them still folds.
const FACE_CLASS_NAME =
  'pointer-events-auto absolute top-1 size-5 shrink-0 cursor-pointer rounded-full ring-2 outline-none focus-visible:z-20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid'

// The gap sits inside the face so a 1.5px ring adds only 1.5px per side: neighbors 4px apart stay 1px clear.
const RING_GAP_CLASS_NAME =
  'ring-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--gap)]'
const ATTENTION_RING_CLASS_NAME =
  'ring-0 after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:shadow-[inset_0_0_0_1px_var(--gap),0_0_0_1.5px_var(--color-status-warning-text)]'
