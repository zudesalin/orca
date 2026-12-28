import { useId, type RefObject } from 'react'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { Badge } from '@/components/ui/badge'
import {
  BotPickFilter,
  BotPickNoMatches,
  BotPickRow,
  BotPickRows,
  FILTER_FROM
} from '@/components/bots/groups/BotPickList'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { botRefKey, isSameBot } from '@/lib/bot-hosts'
import type { AgentSessionContinuationBotState } from './useAgentSessionContinuationBot'

export function AgentSessionContinuationBotField({
  state,
  botFieldRef,
  botFilterRef,
  busy
}: {
  state: AgentSessionContinuationBotState
  botFieldRef: RefObject<HTMLDivElement | null>
  botFilterRef: RefObject<HTMLInputElement | null>
  busy: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { bots, shownBots, owner, pickedBot, pickedBotMoves } = state
  const targetLabelId = useId()
  const hasWorktree = state.worktree !== null
  const toggle = state.botEligible ? (
    <div className="grid min-w-0 gap-1.5">
      <span id={targetLabelId} className="text-[13px] font-medium">
        {t('components.agentSessionContinuation.handOffTo', 'Hand off to')}
      </span>
      <ToggleGroup
        type="single"
        variant="segmented-card"
        size="xs"
        aria-labelledby={targetLabelId}
        value={state.target}
        disabled={busy}
        onValueChange={(value) => {
          if (value === 'agent' || value === 'bot') {
            state.selectTarget(value)
          }
        }}
      >
        <ToggleGroupItem value="agent">
          {t('components.agentSessionContinuation.handOffAgent', 'Agent')}
        </ToggleGroupItem>
        <ToggleGroupItem value="bot">
          {t('components.agentSessionContinuation.handOffBot', 'Bot')}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  ) : null

  const field = state.botMode ? (
    <div
      className="grid min-w-0 gap-1.5 outline-none"
      ref={botFieldRef}
      tabIndex={-1}
      role="group"
      aria-label={t('components.agentSessionContinuation.botMainChat', 'Bot main chat')}
    >
      <label className="text-[13px] font-medium">
        {t('components.agentSessionContinuation.botMainChat', 'Bot main chat')}
      </label>
      {bots.length > FILTER_FROM ? (
        <BotPickFilter value={state.query} inputRef={botFilterRef} onChange={state.setQuery} />
      ) : null}
      {!hasWorktree ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.agentSessionContinuation.workspaceUnavailable',
            'This workspace is no longer available.'
          )}
        </p>
      ) : bots.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.agentSessionContinuation.noBots',
            'No bots are available for this workspace host.'
          )}
        </p>
      ) : shownBots.length === 0 ? (
        <BotPickNoMatches filterRef={botFilterRef} onChange={state.setQuery} />
      ) : (
        <BotPickRows>
          <RadioGroup
            aria-label={t('components.agentSessionContinuation.botMainChat', 'Bot main chat')}
            value={state.pickedKey ?? ''}
            onValueChange={(key) => state.pickBot(key)}
            layout="rows"
          >
            {shownBots.map((bot) => {
              const key = botRefKey(bot)
              const has = owner !== null && isSameBot(bot, owner)
              return (
                <RadioGroupItemSlot key={key} value={key} disabled={busy}>
                  <BotPickRow
                    picture={<BotAvatar bot={bot} className="size-7 rounded-lg text-sm" />}
                    name={bot.name}
                    detail={state.purposes.get(key) ?? null}
                    on={key === state.pickedKey}
                    pop={state.poppedKey === key}
                    trailing={
                      <span className="flex shrink-0 items-center gap-1.5">
                        {has ? (
                          <span className="text-xs text-muted-foreground">
                            {t('bots.handToBot.hasIt', 'Has it now')}
                          </span>
                        ) : null}
                        <Badge variant="compactSubtle">
                          {t('bots.handToBot.mainChat', 'main')}
                        </Badge>
                      </span>
                    }
                  />
                </RadioGroupItemSlot>
              )
            })}
          </RadioGroup>
        </BotPickRows>
      )}
      {pickedBot && pickedBotMoves && owner ? (
        <p className="flex items-start gap-2 text-xs leading-[18px] text-muted-foreground">
          <BotAvatar bot={owner} className="mt-px size-4 shrink-0 rounded text-[9px]" />
          <span>
            {t(
              'bots.handToBot.moveNote',
              '{{owner}} has this workspace now. Handing it over moves it, and its agents, to {{bot}}.',
              { owner: owner.name, bot: pickedBot.name }
            )}
          </span>
        </p>
      ) : pickedBot && !pickedBotMoves ? (
        <p className="flex items-start gap-2 text-xs leading-[18px] text-muted-foreground">
          <BotAvatar bot={pickedBot} className="mt-px size-4 shrink-0 rounded text-[9px]" />
          <span>
            {t(
              'bots.handToBot.mainNote',
              "Hands this off to {{bot}}'s main chat; the workspace stays where it is.",
              { bot: pickedBot.name }
            )}
          </span>
        </p>
      ) : null}
      {state.failure ? <DialogError>{state.failure}</DialogError> : null}
    </div>
  ) : null

  if (!toggle && !field) {
    return null
  }
  return (
    <>
      {toggle}
      {field}
    </>
  )
}
