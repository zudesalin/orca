import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import {
  suggestedBotAgent,
  suggestedBotName,
  suggestedBotPurpose
} from '#shared/bots/work/hand-over-workspace'
import { MobileNewBotSheet } from '../../bots/create/MobileNewBotSheet'
import type { ListedHostBots } from '../../bots/host-bot-listing'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import { newBotComputers } from '../../bots/create/new-bot-computers'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import type { HostScreenController } from '../use-host-screen-controller'
import { handToBotFailureLine, handToBotName, handWorkspaceToBot } from './hand-to-bot-operations'
import { WorkspaceHandToBotSheet, type HandToBotSeed } from './workspace-hand-to-bot-sheet'

/** Hand to bot… from the workspace menu: its picker swaps into the menu's drawer, and New bot… opens
 *  the New bot sheet once that drawer has closed, coming back to the picker unless the bot took it. */
export function useWorkspaceHandToBot(args: {
  controller: HostScreenController
  /** Closes the workspace menu's drawer, then runs `then`. */
  closeMenuThen: (then: () => void) => void
}) {
  const { controller, closeMenuThen } = args
  const { bots, client, state, hostCapabilities } = controller
  const supportsMainChat = hostCapabilities.includes(BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY)
  const handoffMode = (row: Worktree): 'move' | 'main' =>
    folderIdOfSelector(row.worktreeId) !== undefined ? 'main' : 'move'
  const t = useMobileTranslation()
  const [target, setTarget] = useState<Worktree | null>(null)
  const [seed, setSeed] = useState<HandToBotSeed | null>(null)
  const [newBotFor, setNewBotFor] = useState<{ row: Worktree; goal: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [hasGoal, setHasGoal] = useState(false)
  const [collapseEpoch, setCollapseEpoch] = useState(0)
  const [wasHidden, setWasHidden] = useState(controller.hidden)
  if (controller.hidden !== wasHidden) {
    setWasHidden(controller.hidden)
    if (controller.hidden) {
      setCollapseEpoch((epoch) => epoch + 1)
    }
  }
  if (controller.hidden) {
    if (target !== null) {
      setTarget(null)
    }
    if (seed !== null) {
      setSeed(null)
    }
    if (newBotFor !== null) {
      setNewBotFor(null)
    }
    if (busy) {
      setBusy(false)
    }
  }
  const collapseEpochRef = useRef(collapseEpoch)
  const afterNewBot = useRef<(() => void) | null>(null)
  useLayoutEffect(() => {
    collapseEpochRef.current = collapseEpoch
    if (controller.hidden) {
      afterNewBot.current = null
    }
  }, [collapseEpoch, controller.hidden])
  // A late failure reads the menu as it is then, not as it was when Create was tapped.
  const menuOpen = useRef(false)
  useEffect(() => {
    menuOpen.current = state.actionTarget !== null
  }, [state.actionTarget])
  // The paired computer's own bots; its Bots switch, off, offers none, as its menu does.
  const listing = bots.find(
    (entry): entry is ListedHostBots =>
      entry.hostId === LOCAL_EXECUTION_HOST_ID && entry.kind === 'listed'
  )
  const handBots = listing && listing.createRefusal !== 'bots-off' ? listing : null
  const computers = useMemo(
    () =>
      newBotComputers({ desktopLabel: state.hostName, listings: bots, serverHosts: [], t }).filter(
        (computer) => computer.hostId === LOCAL_EXECUTION_HOST_ID
      ),
    [state.hostName, bots, t]
  )

  const reopen = (row: Worktree, next: HandToBotSeed) => {
    setSeed(next)
    setTarget(row)
    state.setActionTarget(row)
  }

  // As a bot's chat row opens it, in its home.
  const openChat = (bot: { name: string; folderWorkspaceId: string }, sessionId: string) =>
    controller.actions.openWorktreeSession(
      { worktreeId: botHomeWorktreeId(bot), displayName: bot.name, repo: bot.name },
      chatPaneKey(sessionId)
    )

  const newBotRow = newBotFor?.row
  const newBotName = newBotRow ? handToBotName(newBotRow) : ''
  const newBotMain = newBotRow ? handoffMode(newBotRow) === 'main' : false
  const newBotSheet =
    handBots && client ? (
      <MobileNewBotSheet
        visible={newBotFor !== null}
        // None while closed, so the hidden form asks the computer for nothing.
        computerId={newBotFor ? LOCAL_EXECUTION_HOST_ID : null}
        computers={computers}
        botsOn={() => handBots.bots}
        clientFor={() => client}
        pairedClientFor={() => client}
        seed={
          newBotRow
            ? {
                proposal: {
                  name: suggestedBotName(newBotName),
                  purpose: suggestedBotPurpose(newBotRow)
                },
                agent: suggestedBotAgent(
                  (newBotRow.agents ?? []).flatMap((agent) => agent.agentType ?? [])
                ),
                takingOver: true,
                origin: newBotMain
                  ? t(
                      'bots.handToBot.newBotOriginMain',
                      "From {{name}}. When you create it, the hand-off lands in the new bot's main chat.",
                      { name: newBotName }
                    )
                  : t(
                      'bots.handToBot.newBotOrigin',
                      'From {{name}}. It takes the workspace over when you create it.',
                      { name: newBotName }
                    )
              }
            : undefined
        }
        onClose={() => {
          if (collapseEpochRef.current !== collapseEpoch) {
            return
          }
          if (newBotFor) {
            const { row, goal } = newBotFor
            const epoch = collapseEpoch
            afterNewBot.current = () => {
              if (collapseEpochRef.current === epoch) {
                reopen(row, { goal })
              }
            }
          }
          setNewBotFor(null)
        }}
        onAfterClose={() => {
          const then = afterNewBot.current
          afterNewBot.current = null
          then?.()
        }}
        onCreated={(bot) => {
          if (!newBotFor) {
            return
          }
          const { row, goal } = newBotFor
          const epoch = collapseEpoch
          controller.newBot.created(LOCAL_EXECUTION_HOST_ID)
          if (collapseEpochRef.current !== epoch) {
            // Complete the submitted handover without touching a newer sheet or navigating.
            void handWorkspaceToBot({
              client,
              row,
              bot,
              goal,
              mode: handoffMode(row),
              hostSupportsMainChat: supportsMainChat
            })
            return
          }
          setNewBotFor(null)
          // The picker comes back with the reason only once this sheet has gone.
          let closed = false
          let failed: (() => void) | null = null
          afterNewBot.current = () => {
            closed = true
            failed?.()
          }
          void handWorkspaceToBot({
            client,
            row,
            bot,
            goal,
            mode: handoffMode(row),
            hostSupportsMainChat: supportsMainChat
          }).then((outcome) => {
            if (collapseEpochRef.current !== epoch) {
              return
            }
            if (outcome.ok) {
              openChat(bot, outcome.sessionId)
              return
            }
            const failure = handToBotFailureLine(outcome, handToBotName(row), bot.name)
            // Only over the list as it was: a menu or sheet opened meanwhile keeps the screen.
            failed = () => {
              if (collapseEpochRef.current === epoch && !menuOpen.current) {
                reopen(row, { goal, made: { bot, failure } })
              }
            }
            if (closed) {
              failed()
            }
          })
        }}
      />
    ) : null

  return {
    /** Null while this computer's Bots are off or unread: the menu offers no Hand to bot…. */
    open:
      handBots && client
        ? (row: Worktree) => {
            setSeed(null)
            setTarget(row)
          }
        : null,
    target,
    /** A hand-over in flight keeps the drawer open, as the desktop's dialog does. */
    busy,
    /** A typed request keeps it open too. */
    hasGoal,
    reset: () => {
      setTarget(null)
      setSeed(null)
      setBusy(false)
    },
    sheet: (row: Worktree, onClose: () => void) => {
      const epoch = collapseEpoch
      return handBots && client ? (
        <WorkspaceHandToBotSheet
          pairedHostId={controller.hostId}
          row={row}
          rows={state.worktrees}
          listing={handBots}
          client={client}
          supportsMainChat={supportsMainChat}
          seed={seed}
          onBusy={(nextBusy) => {
            if (collapseEpochRef.current === epoch) {
              setBusy(nextBusy)
            }
          }}
          setHasGoal={setHasGoal}
          onNewBot={(goal) =>
            closeMenuThen(() => {
              if (collapseEpochRef.current === epoch) {
                setNewBotFor({ row, goal })
              }
            })
          }
          onHandedOver={(bot, sessionId) => {
            if (collapseEpochRef.current === epoch) {
              onClose()
              openChat(bot, sessionId)
            }
          }}
          onClose={onClose}
        />
      ) : null
    },
    newBotSheet
  }
}
