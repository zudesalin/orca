// Handing a workspace to a bot from the workspace menu or the Hand off dialog: move it under the bot's
// home, then tell the bot in its Home chat, leaving no half-done hand-over when either fails.
import { takeOverWorkspace } from '@/lib/bot-catalog'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Translate } from '@/i18n/use-translate'
import {
  withBotTakeOverContext,
  type BotTakeOver
} from '../../../../../shared/bots/work/bot-take-over'
import {
  handOverWorkspace,
  type HandOverOutcome
} from '../../../../../shared/bots/work/hand-over-workspace'
import type { Bot } from '../../../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { botErrorMessage, botFailureMessage } from '../core/bot-presentation'
import {
  botHomeParentFor,
  moveUnderParent,
  placementOf,
  restorePlacement
} from './hand-to-bot-workspace'

export type HandOffWorkspaceToBotOutcome =
  | HandOverOutcome
  | { ok: false; stage: 'cantMove' }
  | { ok: false; stage: 'unsupported' }

export function handOffWorkspaceToBot(args: {
  worktree: Worktree
  bot: Bot
  takeOver: BotTakeOver
  /** Saved session context to continue the work from, sent when the bot's host takes it. */
  context?: string | null
  hostSupportsContext: boolean
  /** 'move' moves the workspace under the bot's home; 'main' hands it into the bot's main chat in place. */
  mode?: 'move' | 'main'
  /** Whether the bot's host takes `handOffToMain`; main mode is refused without it. */
  hostSupportsMainChat?: boolean
}): Promise<HandOffWorkspaceToBotOutcome> {
  const { worktree, bot, takeOver, context, hostSupportsContext } = args
  if (args.mode === 'main') {
    if (!args.hostSupportsMainChat) {
      return Promise.resolve({ ok: false, stage: 'unsupported' })
    }
    return handOverWorkspace({
      move: () => Promise.resolve(),
      notify: () =>
        takeOverWorkspace(bot, {
          chat: 'home',
          takeOver: withBotTakeOverContext(
            { ...takeOver, handOffToMain: true },
            context,
            hostSupportsContext
          )
        }),
      restore: () => Promise.resolve()
    })
  }
  const home = botHomeParentFor(worktree, bot)
  if (!home) {
    return Promise.resolve({ ok: false, stage: 'cantMove' })
  }
  const before = placementOf(worktree)
  return handOverWorkspace({
    move: () => moveUnderParent(worktree, home),
    notify: () =>
      takeOverWorkspace(bot, {
        chat: 'home',
        takeOver: withBotTakeOverContext(takeOver, context, hostSupportsContext)
      }),
    restore: () => restorePlacement(worktree, before, folderWorkspaceKey(bot.folderWorkspaceId))
  })
}

/** The host's own refusal reason when it worded one for people; a generic retry otherwise. */
function handOffReason(error: unknown): string {
  const coded = botFailureMessage(error)
  if (coded) {
    return coded
  }
  if (error instanceof RuntimeRpcCallError && error.code === 'invalid_argument') {
    const text = error.message.trim()
    if (text && !/^[a-z0-9_]+$/.test(text)) {
      return text
    }
  }
  return botErrorMessage(error)
}

/** A failed hand-over as the dialog shows it: why it failed, and where the workspace sits now. */
export function handOffWorkspaceToBotFailureMessage(
  t: Translate,
  outcome: Exclude<HandOffWorkspaceToBotOutcome, { ok: true }>,
  workspaceName: string,
  bot: Bot
): string {
  if (outcome.stage === 'cantMove') {
    return t('bots.handToBot.cantMove', "{{name}} can't move under {{bot}} from here.", {
      name: workspaceName,
      bot: bot.name
    })
  }
  if (outcome.stage === 'unsupported') {
    return t(
      'bots.handToBot.mainUnsupported',
      "{{bot}} can't take a hand-off into its main chat from here. Update Orca on its computer and try again.",
      { bot: bot.name }
    )
  }
  const reason = handOffReason(outcome.error)
  if (outcome.stage === 'move') {
    return t(
      'components.agentSessionContinuation.handOffMoveFailed',
      'Could not hand {{name}} over to {{bot}}: {{reason}}',
      { name: workspaceName, bot: bot.name, reason }
    )
  }
  return outcome.placement === 'restored'
    ? t('bots.handToBot.putBack', '{{reason}} {{name}} stayed where it was.', {
        reason,
        name: workspaceName
      })
    : outcome.placement === 'moved-since'
      ? t('bots.handToBot.movedSince', '{{reason}} {{name}} stays where you moved it.', {
          reason,
          name: workspaceName
        })
      : t(
          'bots.handToBot.leftMoved',
          '{{reason}} {{name}} is under {{bot}} now; move it back from its menu.',
          { reason, name: workspaceName, bot: bot.name }
        )
}
