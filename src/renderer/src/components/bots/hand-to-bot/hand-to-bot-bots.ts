import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { sortBotsBySidebarOrder } from '../../../../../shared/bots/workspaces/bot-homes'
import type { Bot } from '../../../../../shared/bot-types'

/** This computer's bots can take a workspace anywhere; a server's bot only one on its own server. */
export function botsForWorkspaceHost(
  listed: readonly Bot[],
  workspaceHostId: ExecutionHostId
): Bot[] {
  return sortBotsBySidebarOrder(
    listed.filter((bot) => bot.hostId === LOCAL_EXECUTION_HOST_ID || bot.hostId === workspaceHostId)
  )
}
