import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isBotHome, type BotHomeOwner } from '../../../../../shared/bots/workspaces/bot-homes'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { activateAndRevealFolderWorkspaceWithOutcome } from './folder-workspace-activation'
import { botHomeFolderOfChat, openBotWorkerHomeTargetInHome } from './bot-worker-home-tab'
import { explicitBotWorkerHomeTarget } from './bot-worker-home-target'
import { listBotWorkerHomeHints } from './bot-worker-home-hints'
import { hintedBotWorkerHome } from './bot-worker-attribution'

export type EnsureBotWorkerTabInChatHomeOptions = {
  /** Host that runs the worker's worktree; omitted when the worktree row already names it. */
  executionHostId?: ExecutionHostId
  /** Opened by automatic sync, so settling reaps it; a user's click protects it from cleanup. */
  autoOpened?: boolean
  /** Leave an already-open tab's selection alone. */
  activateExisting?: boolean
}

function openInHome(
  homeFolder: Parameters<typeof explicitBotWorkerHomeTarget>[2],
  workspaceKey: string,
  opts?: EnsureBotWorkerTabInChatHomeOptions
): boolean {
  const state = useAppStore.getState()
  const starterHome = hintedBotWorkerHome(
    selectFolderWorkspaces(state),
    listBotWorkerHomeHints(),
    workspaceKey,
    opts?.executionHostId
  )
  const target = explicitBotWorkerHomeTarget(
    state,
    workspaceKey,
    starterHome ?? homeFolder,
    opts?.executionHostId
  )
  if (!target) {
    return false
  }
  return (
    openBotWorkerHomeTargetInHome(
      target,
      {
        ...(opts?.executionHostId ? { executionHostId: opts.executionHostId } : {}),
        providesInitialSurface: true,
        notifyHostRuntime: false,
        ...(opts?.autoOpened ? { autoOpened: true } : {}),
        ...(opts?.activateExisting === false ? { activateExisting: false } : {})
      },
      activateAndRevealFolderWorkspaceWithOutcome
    ) !== null
  )
}

/** Opens or activates a worker's worktree tab in Home of the chat that started it; false when it cannot. */
export function ensureBotWorkerTabInChatHome(
  chatSessionId: string,
  workspaceKey: string,
  opts?: EnsureBotWorkerTabInChatHomeOptions
): boolean {
  const homeFolder = botHomeFolderOfChat(chatSessionId)
  return homeFolder ? openInHome(homeFolder, workspaceKey, opts) : false
}

/** Opens or activates a worker's worktree tab in a known bot's (or group's) Home; false when it cannot. */
export function ensureBotWorkerTabInBotHome(
  bot: BotHomeOwner & Pick<BotHomeOwner, 'folderWorkspaceId'>,
  workspaceKey: string,
  opts?: EnsureBotWorkerTabInChatHomeOptions
): boolean {
  const homeFolder = selectFolderWorkspaces(useAppStore.getState()).find((folder) =>
    isBotHome(folder, bot)
  )
  return homeFolder ? openInHome(homeFolder, workspaceKey, opts) : false
}
