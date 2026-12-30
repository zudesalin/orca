import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
// Hand to bot…: pick a bot (or make one) for a workspace and, optionally, say what it should do. The
// workspace moves under the bot's home and its agents keep running as the bot's workers.
import { botRefKey, isSameBot } from '@/lib/bot-hosts'
import React, { useMemo, useRef, useState } from 'react'
import { ChevronRight, Plus } from 'lucide-react'
import { useAppStore } from '@/store'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { preventOutsideDismissWhenDirty } from '@/lib/overlay-interaction/outside-dismiss-guard'
import { useBots } from '@/lib/bot-catalog'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { botHostHas } from '@/lib/bot-host-status'
import { projectGroupIdFromRepoId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { BOT_TAKE_OVER_GOAL_MAX } from '../../../../../shared/bots/work/bot-take-over'
import {
  worktreeOwnerHostIds,
  worktreeOwnerMatchesHost
} from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import type { Bot } from '../../../../../shared/bot-types'
import { BotAvatar } from '../avatars/BotAvatar'
import { BotCreateButton } from '../create/BotCreateButton'
import { BotPickAvatar } from '../BotPickAvatar'
import {
  BotPickFilter,
  BotPickRow,
  BotPickRows,
  FILTER_FROM,
  filterByName
} from '../groups/BotPickList'
import { NewBotDialog } from '../create/NewBotDialog'
import { openBotSession } from '../chats/bot-session-open'
import { botOfFolders, selectFolderAncestors } from '../workspaces/use-worktree-bot'
import { useBotPurposes } from '../create/use-bot-purposes'
import { closeHandToBot, type HandToBotRequest } from './hand-to-bot-open'
import { botsForWorkspaceHost } from './hand-to-bot-bots'
import { botTakeOverForWorktree } from './bot-take-over-source'
import { handOffWorkspaceToBot, handOffWorkspaceToBotFailureMessage } from './hand-off-workspace'
import {
  suggestedBotAgent,
  suggestedBotName,
  suggestedBotPurpose
} from '../../../../../shared/bots/work/hand-over-workspace'

const NEW_BOT_TILE =
  'flex size-7 items-center justify-center rounded-lg border border-dashed border-input text-muted-foreground'

export function HandToBotFlow({
  request
}: {
  request: HandToBotRequest
}): React.JSX.Element | null {
  const { worktree } = request
  const t = useTranslate()
  // 'made': the new bot exists and takes the workspace over; the picker returns only if that fails.
  const [step, setStep] = useState<'pick' | 'new' | 'made'>('pick')
  const [goal, setGoal] = useState('')
  // Host and id: the same id can name a bot on this computer and one on the workspace's server.
  const [pickedKey, setPickedKey] = useState<string | null>(null)
  const [popped, setPopped] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  // The same id can also name a copy on another computer, so the clicked row says which one this is.
  const workspaceHostId = useAppStore((s) => {
    const hostId = getExecutionHostIdForWorktree(s, worktree.id)
    return !worktree.hostId || worktreeOwnerMatchesHost(worktree, hostId)
      ? hostId
      : worktreeOwnerHostIds(worktree)[0]
  })
  const listed = useBots()
  // This computer's bots can take a workspace anywhere; a server's bot only one on its own server.
  const bots = useMemo(
    () => botsForWorkspaceHost(listed, workspaceHostId),
    [listed, workspaceHostId]
  )
  // A bot made here may go where the listed ones may: this computer, or the workspace's own server.
  const newBotHosts = useMemo(
    () => [...new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID, workspaceHostId])],
    [workspaceHostId]
  )
  const purposes = useBotPurposes()
  const folders = useAppStoreWithHostStatuses((s, statuses) =>
    selectFolderAncestors(s, statuses, worktree)
  )
  const owner = botOfFolders(folders, bots)
  const folderWorkspace = projectGroupIdFromRepoId(worktree.repoId) !== null
  const agents = useWorktreeAgentRows(worktree.id).filter((row) => row.rowSource !== 'subagent')
  const shown = filterByName(bots, query, (bot) => bot.name)
  const picked = shown.find((bot) => botRefKey(bot) === pickedKey) ?? null
  const pickedMoves =
    picked !== null && !folderWorkspace && !(owner !== null && isSameBot(picked, owner))
  const name = worktree.displayName

  /** Moves the workspace, then tells the bot in its Home chat. When either fails the picker stays open on
   *  the reason, with the workspace where it was, so the owner can try again. */
  const handOver = async (bot: Bot): Promise<boolean> => {
    setFailure(null)
    const trimmed = goal.trim()
    const worker = request.worker
    const takeOverWorker = worker
      ? {
          dispatchId: worker.dispatchId,
          title: worker.title,
          ...(worker.agent ? { agent: worker.agent } : {}),
          ...(worker.state ? { state: worker.state } : {}),
          ...(worker.branch ? { branch: worker.branch } : {}),
          ...(worker.progress ? { progress: worker.progress } : {}),
          ...(worker.summary ? { summary: worker.summary } : {})
        }
      : undefined
    const takeOver = {
      ...botTakeOverForWorktree(
        useAppStore.getState(),
        worktree,
        agents.map((row) => row.agentType)
      ),
      ...(trimmed ? { goal: trimmed } : {}),
      ...(takeOverWorker ? { worker: takeOverWorker } : {})
    }
    const moves = !folderWorkspace && !(owner !== null && isSameBot(bot, owner))
    const outcome = await handOffWorkspaceToBot({
      worktree,
      bot,
      takeOver,
      hostSupportsContext: false,
      mode: moves ? 'move' : 'main',
      hostSupportsMainChat: botHostHas(bot.hostId, BOTS_TAKE_OVER_MAIN_CHAT_RUNTIME_CAPABILITY)
    })
    if (outcome.ok) {
      openBotSession(bot, outcome.sessionId)
      return true
    }
    setFailure(handOffWorkspaceToBotFailureMessage(t, outcome, name, bot))
    return false
  }

  const submit = async (): Promise<void> => {
    if (!picked || busy) {
      return
    }
    setBusy(true)
    const done = await handOver(picked)
    setBusy(false)
    if (done) {
      closeHandToBot()
    }
  }

  if (step === 'new') {
    const agent = suggestedBotAgent(agents.map((row) => row.agentType))
    return (
      <NewBotDialog
        open
        // Closing it comes back here; creating the bot does only when the hand-over fails, with its reason.
        onOpenChange={(open, made) => {
          if (!open) {
            setStep(made ? 'made' : 'pick')
          }
        }}
        initialName={suggestedBotName(name)}
        initialPurpose={suggestedBotPurpose(worktree)}
        initialSetup={agent ? { agent } : undefined}
        takingOver
        hosts={newBotHosts}
        origin={t(
          folderWorkspace ? 'bots.handToBot.newBotOriginMain' : 'bots.handToBot.newBotOrigin',
          folderWorkspace
            ? "From {{name}}. When you create it, the hand-off lands in the new bot's main chat."
            : 'From {{name}}. It takes the workspace over when you create it.',
          { name }
        )}
        // Its Home is open by now, if it could open; the hand-over is its first turn there.
        onCreated={(bot) => {
          setQuery('')
          setPickedKey(botRefKey(bot))
          setBusy(true)
          void handOver(bot).then((done) => {
            setBusy(false)
            if (done) {
              closeHandToBot()
            } else {
              setStep('pick')
            }
          })
        }}
      />
    )
  }

  if (step === 'made') {
    return null
  }

  const count = agents.length
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) {
          closeHandToBot()
        }
      }}
    >
      <DialogContent
        className="max-w-md sm:max-w-md"
        onInteractOutside={preventOutsideDismissWhenDirty(() => goal.trim() !== '')}
      >
        <DialogHeader>
          <DialogTitle>{t('bots.handToBot.title', 'Hand {{name}} to a bot', { name })}</DialogTitle>
          <DialogDescription>
            {count === 0
              ? t('bots.handToBot.noAgents', 'It has no agents running.')
              : count === 1
                ? t('bots.handToBot.oneAgent', 'Its agent keeps running and works for the bot.')
                : t(
                    'bots.handToBot.agents',
                    'Its {{n}} agents keep running and work for the bot.',
                    {
                      n: count
                    }
                  )}
          </DialogDescription>
        </DialogHeader>
        <form
          ref={formRef}
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          onKeyDown={(event) => {
            if (isScreenSubmitShortcut(event)) {
              event.preventDefault()
              formRef.current?.requestSubmit()
            }
          }}
        >
          <div>
            {bots.length > FILTER_FROM || query !== '' ? (
              <BotPickFilter value={query} onChange={setQuery} />
            ) : null}
            <BotPickRows>
              <BotPickRow
                onClick={() => setStep('new')}
                picture={
                  <span className={NEW_BOT_TILE}>
                    <Plus className="size-3.5" />
                  </span>
                }
                name={t('bots.handToBot.newBot', 'New bot…')}
                detail={t('bots.handToBot.newBotNote', 'Set one up for this workspace')}
                on={false}
                trailing={<ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
              />
              <RadioGroup
                aria-label={t('bots.handToBot.pick', 'Bots')}
                value={pickedKey ?? ''}
                onValueChange={(key) => {
                  setPopped(key)
                  setPickedKey(key)
                }}
                layout="rows"
              >
                {shown.map((bot) => {
                  const has = owner !== null && isSameBot(bot, owner)
                  const key = botRefKey(bot)
                  return (
                    <RadioGroupItemSlot key={key} value={key} disabled={busy}>
                      <BotPickRow
                        picture={<BotPickAvatar bot={bot} className="size-7 rounded-lg text-sm" />}
                        name={bot.name}
                        detail={purposes.get(botRefKey(bot)) ?? null}
                        on={key === pickedKey}
                        pop={popped === key}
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
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hand-to-bot-goal">
              {t('bots.handToBot.goal', 'What should it do with this?')}
              <span className="font-normal text-muted-foreground">
                {t('bots.handToBot.optional', '(optional)')}
              </span>
            </Label>
            <Input
              id="hand-to-bot-goal"
              value={goal}
              maxLength={BOT_TAKE_OVER_GOAL_MAX}
              autoComplete="off"
              placeholder={t('bots.handToBot.goalPlaceholder', 'e.g. get it merged by Friday')}
              onChange={(event) => setGoal(event.target.value)}
            />
          </div>
          {owner && picked && pickedMoves ? (
            <p className="flex items-start gap-2 text-xs leading-[18px] text-muted-foreground">
              <BotAvatar bot={owner} className="mt-px size-4 shrink-0 rounded text-[9px]" />
              <span>
                {t(
                  'bots.handToBot.moveNote',
                  '{{owner}} has this workspace now. Handing it over moves it, and its agents, to {{bot}}.',
                  { owner: owner.name, bot: picked.name }
                )}
              </span>
            </p>
          ) : picked && !pickedMoves ? (
            <p className="flex items-start gap-2 text-xs leading-[18px] text-muted-foreground">
              <BotAvatar bot={picked} className="mt-px size-4 shrink-0 rounded text-[9px]" />
              <span>
                {t(
                  'bots.handToBot.mainNote',
                  "Hands this off to {{bot}}'s main chat; the workspace stays where it is.",
                  { bot: picked.name }
                )}
              </span>
            </p>
          ) : null}
          {failure ? (
            <p role="alert" className="text-xs leading-[18px] text-destructive">
              {failure}
            </p>
          ) : null}
          <div className="flex justify-end">
            <BotCreateButton type="submit" busy={busy} disabled={!picked || busy}>
              {picked && !pickedMoves
                ? t('bots.handToBot.handOffToMain', 'Hand off to main')
                : owner && picked
                  ? t('bots.handToBot.moveTo', 'Move to {{bot}}', { bot: picked.name })
                  : t('bots.handToBot.handOver', 'Hand over')}
            </BotCreateButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
