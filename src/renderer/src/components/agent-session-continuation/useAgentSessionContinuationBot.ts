import { useMemo, useState } from 'react'
import type { RefObject } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { projectGroupIdFromRepoId } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { useAppStoreWithHostStatusesWhen } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import { useBotPurposes } from '@/components/bots/create/use-bot-purposes'
import { botOfFolders, selectFolderAncestors } from '@/components/bots/workspaces/use-worktree-bot'
import { botRefKey, isSameBot } from '@/lib/bot-hosts'
import { botHostHas } from '@/lib/bot-host-status'
import { openBotSession } from '@/components/bots/chats/bot-session-open'
import { botsForWorkspaceHost } from '@/components/bots/hand-to-bot/hand-to-bot-bots'
import { botTakeOverForWorktree } from '@/components/bots/hand-to-bot/bot-take-over-source'
import {
  handOffWorkspaceToBot,
  handOffWorkspaceToBotFailureMessage
} from '@/components/bots/hand-to-bot/hand-off-workspace'
import {
  BOTS_TAKE_OVER_CONTEXT_RUNTIME_CAPABILITY,
  BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY
} from '../../../../shared/bot-runtime-capabilities'
import {
  buildAgentSessionContinuationPrompt,
  type AgentSessionContinuationContextMode,
  type AgentSessionContinuationRequest
} from '../../../../shared/agent-session/conversation-context/agent-session-continuation'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { useAppStore } from '@/store'
import { useTranslate } from '@/i18n/use-translate'
import { filterByName } from '@/components/bots/groups/BotPickList'

const NO_BOTS: Bot[] = []
const NO_FOLDERS: readonly FolderWorkspace[] = []

/** The bot hand-off side of the continuation dialog: eligibility, picker state and the move-and-tell start. */
export function useAgentSessionContinuationBot(args: {
  open: boolean
  request: AgentSessionContinuationRequest | null
  contextMode: AgentSessionContinuationContextMode
  abortRef: RefObject<AbortController | null>
  onClose: () => void
  onStarted?: () => void
}) {
  const { open, request, contextMode, abortRef, onClose, onStarted } = args
  const t = useTranslate()
  const [targetPick, setTargetPick] = useState<{
    request: AgentSessionContinuationRequest | null
    target: 'agent' | 'bot'
  } | null>(null)
  const [botPick, setBotPick] = useState<{
    request: AgentSessionContinuationRequest | null
    key: string | null
    popped: string | null
  }>({ request: null, key: null, popped: null })
  const [botQuery, setBotQuery] = useState('')
  const [botFailure, setBotFailure] = useState<{
    request: AgentSessionContinuationRequest
    message: string
  } | null>(null)
  // One start's own token: a closed or reopened dialog no longer waits on a hand-over it left behind.
  const [startingFor, setStartingFor] = useState<{
    request: AgentSessionContinuationRequest
  } | null>(null)
  if (!open) {
    if (targetPick) {
      setTargetPick(null)
    }
    if (botPick.request !== null || botPick.key !== null || botPick.popped !== null) {
      setBotPick({ request: null, key: null, popped: null })
    }
    if (botQuery) {
      setBotQuery('')
    }
    if (botFailure) {
      setBotFailure(null)
    }
    if (startingFor) {
      setStartingFor(null)
    }
  }

  const botsEnabled = useBotsEnabled()
  const worktree = useWorktreeById(open && request ? request.worktreeId : null)
  // Every workspace can be handed into a bot's main chat; only a git worktree can also move under its home.
  const botEligible = botsEnabled && worktree !== null
  const folderWorkspace = worktree !== null && projectGroupIdFromRepoId(worktree.repoId) !== null
  const target: 'agent' | 'bot' =
    botEligible && targetPick?.request === request && targetPick.target === 'bot' ? 'bot' : 'agent'
  const botMode = target === 'bot'
  const workspaceHostId = useAppStore((s) => getExecutionHostIdForWorktree(s, worktree?.id ?? null))
  const listedBots = useBots(botMode)
  const bots = useMemo(
    () => (botMode ? botsForWorkspaceHost(listedBots, workspaceHostId) : NO_BOTS),
    [botMode, listedBots, workspaceHostId]
  )
  const purposes = useBotPurposes(botMode)
  const folders = useAppStoreWithHostStatusesWhen(
    botMode && worktree !== null,
    (s, statuses) => (worktree ? selectFolderAncestors(s, statuses, worktree) : NO_FOLDERS),
    NO_FOLDERS
  )
  const owner = botOfFolders(folders, bots)
  const agentRows = useWorktreeAgentRows(worktree?.id ?? '', botMode && worktree !== null)
  const pickedKey = botPick.request === request ? botPick.key : null
  const poppedKey = botPick.request === request ? botPick.popped : null
  const pickedBot = bots.find((bot) => botRefKey(bot) === pickedKey) ?? null
  const pickedBotHasIt = pickedBot !== null && owner !== null && isSameBot(pickedBot, owner)
  const pickedBotMoves =
    pickedBot !== null && worktree !== null && !folderWorkspace && !pickedBotHasIt
  const shownBots = useMemo(
    () => (botMode ? filterByName(bots, botQuery, (bot) => bot.name) : NO_BOTS),
    [botMode, bots, botQuery]
  )
  const failure = botFailure?.request === request ? botFailure.message : null
  const starting = open && startingFor?.request === request

  const selectTarget = (next: 'agent' | 'bot'): void => {
    setTargetPick({ request, target: next })
    setBotFailure(null)
  }
  const pickBot = (key: string): void => {
    setBotPick({ request, key, popped: key })
    setBotFailure(null)
  }

  const start = async (): Promise<void> => {
    const preparing = request === null
    if (!request || !worktree || !pickedBot || starting || preparing) {
      return
    }
    const prompt = buildAgentSessionContinuationPrompt(request.source, contextMode)
    if (!prompt) {
      setBotFailure({
        request,
        message: t(
          'components.agentSessionContinuation.noContext',
          'No session context is available to continue in a new session.'
        )
      })
      return
    }
    const startToken = { request }
    // Aborts when the dialog closes or moves to another request; a sent hand-over still settles.
    const signal = abortRef.current?.signal
    setBotFailure(null)
    setStartingFor(startToken)
    const takeOver = botTakeOverForWorktree(
      useAppStore.getState(),
      worktree,
      agentRows.filter((row) => row.rowSource !== 'subagent').map((row) => row.agentType)
    )
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot: pickedBot,
      takeOver,
      context: prompt,
      hostSupportsContext: botHostHas(pickedBot.hostId, BOTS_TAKE_OVER_CONTEXT_RUNTIME_CAPABILITY),
      mode: pickedBotMoves ? 'move' : 'main',
      hostSupportsMainChat: botHostHas(
        pickedBot.hostId,
        BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY
      )
    })
    setStartingFor((current) => (current === startToken ? null : current))
    if (signal?.aborted) {
      return
    }
    if (outcome.ok) {
      openBotSession(pickedBot, outcome.sessionId)
      onClose()
      onStarted?.()
      return
    }
    setBotFailure({
      request,
      message: handOffWorkspaceToBotFailureMessage(t, outcome, worktree.displayName, pickedBot)
    })
  }

  return {
    botEligible,
    botMode,
    target,
    selectTarget,
    worktree,
    bots,
    shownBots,
    purposes,
    owner,
    pickedBot,
    pickedBotHasIt,
    pickedBotMoves,
    pickedKey,
    poppedKey,
    query: botQuery,
    setQuery: setBotQuery,
    pickBot,
    failure,
    starting,
    start
  }
}

export type AgentSessionContinuationBotState = ReturnType<typeof useAgentSessionContinuationBot>
