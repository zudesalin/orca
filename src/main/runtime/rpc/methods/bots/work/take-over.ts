// `bots.takeOver`: the owner handed a bot a workspace (Hand to bot…), which Orca moved under the
// bot's home, or (with `handOffToMain`) left where it is and handed over into the bot's main chat.
// Orca tells the bot in its Home chat, layered on that conversation; the `chat` param is kept for
// older clients and ignored. A turn the chat refuses is an error, so the owner's client can retry or
// put a moved workspace back.
import {
  botTakeOverKickoff,
  type BotTakeOver,
  type BotTakeOverWorker
} from '#shared/bots/work/bot-take-over'
import type { TookOverNotice } from '#shared/native-chat/took-over-notice'
import { BOT_HANDED_PAIRED_WORKSPACES_MAX, type Bot } from '#shared/bot-types'
import type { WorkspaceBotOwner } from '#shared/worktree/types'
import { BotTakeOverParams } from '#shared/rpc-contract/bots-params'
import { errorMessage } from '#shared/errors/error-message'
import { runtimeBotChats } from '../../../../../bots/chats/bot-chat-session'
import { chatThatTookIt } from '../../../../../bots/runs/bot-automation-sessions'
import { forgetPairedReads } from '../../../../../bots/work/bot-paired-handed-agents'
import type { RuntimeBotsPart } from '../../../../agent-session/runtime-bots-part'
import type { RuntimeHostPart } from '../../../../construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../../../orchestration/runtime-orchestration-part'
import type { RuntimeWorkspacesPart } from '../../../../workspaces/runtime-workspaces-part'
import { ownerOnly } from '../access/caller-gates'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { stopWorkerAndHelpers } from '../../orchestration/worker/worker-stop'

export const BOT_TAKE_OVER_METHOD = defineMethod({
  name: 'bots.takeOver',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'execution-host', teammate: 'refused' },
  params: BotTakeOverParams,
  handler: async ({ botId, takeOver }, context) => {
    const { runtime } = context
    runtime.parts.bots.records.assertEnabled()
    ownerOnly(context, 'Only your owner hands you a workspace, in Orca.')
    const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
    if (!bot) {
      throw new InvalidArgumentError('bot_not_found')
    }
    const chats = runtimeBotChats(runtime)
    const worker = takeOver.worker ? resolveWorkerForTakeOver(runtime, takeOver) : undefined
    const text = botTakeOverKickoff(worker ? { ...takeOver, worker } : takeOver)
    const sender: { kind: 'took-over'; tookOver: TookOverNotice } = {
      kind: 'took-over',
      tookOver: {
        workspace: takeOver.workspace.name,
        ...(takeOver.goal ? { goal: takeOver.goal } : {}),
        home: true
      }
    }
    let sessionId: string
    try {
      sessionId = chatThatTookIt(await chats.sendToChat(bot.id, 'owner', text, sender)).sessionId
    } catch (error) {
      throw new InvalidArgumentError(
        `${bot.name} couldn't take ${takeOver.workspace.name}: ${errorMessage(error)}`
      )
    }
    const handOffToMain = takeOver.handOffToMain === true
    if (!handOffToMain) {
      await stampHandedOverWorkspace(runtime, bot, takeOver.workspace, undefined)
      await rememberPairedWorkspace(runtime, bot, takeOver.workspace)
    }
    if (worker) {
      await stopWorkerAndHelpers(runtime, worker.dispatchId, undefined).catch((error: unknown) =>
        console.warn('[bots] could not stop the handed-over worker', worker.dispatchId, error)
      )
    }
    return { sessionId }
  }
})

/** Checks the worker exists on this computer and fills in what its Task and Dispatch recorded. */
function resolveWorkerForTakeOver(
  runtime: { parts: { orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'> } },
  takeOver: BotTakeOver
): BotTakeOverWorker {
  const worker = takeOver.worker
  if (!worker) {
    throw new InvalidArgumentError('No worker named for hand-over.')
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const dispatch = db.workerDispatches.getWorkerDispatch(worker.dispatchId)
  const context = db.dispatches.getDispatchContextById(worker.dispatchId)
  if (!dispatch && !context) {
    throw new InvalidArgumentError(
      `Couldn't hand over worker ${worker.title}: it is no longer on this computer.`
    )
  }
  if (
    dispatch?.worktree_id !== undefined &&
    dispatch.worktree_id !== null &&
    dispatch.worktree_id !== takeOver.workspace.id
  ) {
    throw new InvalidArgumentError(
      `Couldn't hand over worker ${worker.title}: it belongs to another workspace.`
    )
  }
  const task = context ? db.tasks.getTask(context.task_id) : undefined
  const spec = task?.spec.trim()
  const summary = task?.result?.trim()
  return {
    ...worker,
    ...(dispatch?.state ? { state: dispatch.state } : {}),
    ...(context?.progress_note?.trim() ? { progress: context.progress_note.trim() } : {}),
    ...(spec ? { spec } : {}),
    ...(summary ? { summary } : {})
  }
}

/** Stamps `how: 'handed-over'` on the workspace's owning host once the bot accepts the hand-over. */
async function stampHandedOverWorkspace(
  runtime: {
    parts: {
      host: Pick<RuntimeHostPart, 'readStoreInstallationId'>
      orchestration: Pick<
        RuntimeOrchestrationPart,
        'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
      >
      workspaces: Pick<RuntimeWorkspacesPart, 'updateManagedWorktreeMeta'>
    }
  },
  bot: Bot,
  workspace: BotTakeOver['workspace'],
  originChatSessionId: string | undefined
): Promise<void> {
  const installationId = await runtime.parts.host.readStoreInstallationId().catch(() => undefined)
  if (!installationId) {
    return
  }
  const botOwner: WorkspaceBotOwner = {
    installationId,
    botId: bot.id,
    how: 'handed-over',
    ...(originChatSessionId ? { originChatSessionId } : {})
  }
  const selector = `id:${workspace.id}`
  const isPaired =
    Boolean(workspace.environment) &&
    (await runtime.parts.orchestration
      .resolveOrchestrationWorkerServer(workspace.environment!)
      .then(
        () => true,
        () => false
      ))
  await (
    isPaired
      ? runtime.parts.orchestration.callOrchestrationWorkerServer(
          workspace.environment!,
          'worktree.set',
          { worktree: selector, botOwner },
          5_000
        )
      : runtime.parts.workspaces.updateManagedWorktreeMeta(
          selector,
          { handedOverBotOwner: botOwner },
          undefined
        )
  ).catch((error: unknown) => console.warn('[bots] could not stamp handed-over workspace', error))
}

/** A paired computer's workspace keeps its link to the bot in that computer's store; the bot keeps
 *  where to ask, so its Activity can show the agents there. */
async function rememberPairedWorkspace(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'callOrchestrationWorkerServer'>
    }
  },
  bot: Bot,
  workspace: BotTakeOver['workspace']
): Promise<void> {
  const { environment } = workspace
  if (!environment) {
    return
  }
  // An answer read before this hand-over still shows the workspace's old parent.
  forgetPairedReads(runtime, environment)
  await runtime.parts.bots.records
    .update(bot.id, (saved) => {
      const others = (saved.handedPairedWorkspaces ?? []).filter(
        (entry) => entry.environmentId !== environment || entry.worktreeId !== workspace.id
      )
      return {
        handedPairedWorkspaces: [
          ...others.slice(-(BOT_HANDED_PAIRED_WORKSPACES_MAX - 1)),
          { environmentId: environment, worktreeId: workspace.id, at: Date.now() }
        ]
      }
    })
    .catch((error: unknown) => console.warn('[bots] could not record a paired hand-over', error))
}
