import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotActivityStatus } from '../../shared/bots/bot-activity-model'
import type { BotHandedAgentObservation } from '../../shared/bots/bot-activity-handed-agents'
import type { Bot } from '../../shared/bot-types'
import type { BotActivityHost } from './bot-activity-host'

export function activityStatus(row: AgentStatusIpcPayload | undefined): BotActivityStatus | null {
  return row
    ? {
        state: row.state,
        ...(row.workingMode ? { workingMode: row.workingMode } : {}),
        prompt: row.prompt,
        stateStartedAt: row.stateStartedAt,
        ...(row.toolName ? { toolName: row.toolName } : {}),
        ...(row.toolInput ? { toolInput: row.toolInput } : {})
      }
    : null
}

/** The agents in workspaces handed to the bot, here and on paired computers. */
export async function readBotHandedAgents(
  host: Pick<
    BotActivityHost,
    'handedWorktreeIds' | 'pairedHandedAgents' | 'agentNamer' | 'dispatchStarterBotId'
  >,
  bot: Bot,
  rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>,
  /** The workspaces under the bot's home, when the caller has read them already. */
  handedWorktreeIds?: ReadonlySet<string>
): Promise<BotHandedAgentObservation[]> {
  // A workspace handed to the bot keeps its own agents; they work for the bot without a Dispatch.
  const handed =
    handedWorktreeIds ??
    (await (host.handedWorktreeIds?.(bot) ?? Promise.resolve(new Set<string>())).catch(
      (error: unknown) => {
        console.error('[bots] failed to read handed workspaces for Activity:', error)
        return new Set<string>()
      }
    ))
  let name: ((row: AgentStatusIpcPayload) => string | null) | undefined
  const localHanded: BotHandedAgentObservation[] = [...rowByPaneKey.values()].flatMap((row) => {
    if (!row.worktreeId || !handed.has(row.worktreeId)) {
      return []
    }
    // A Dispatch started from another bot's chat belongs to that bot while it runs in this home's workspace.
    const dispatchId = row.orchestration?.dispatchId
    const starter = dispatchId ? host.dispatchStarterBotId?.(dispatchId) : null
    if (starter && starter !== bot.id) {
      return []
    }
    name ??= host.agentNamer?.() ?? (() => null)
    const title = name(row)
    return [
      {
        paneKey: row.paneKey,
        entry: {
          ...activityStatus(row)!,
          ...(row.interactivePrompt ? { interactivePrompt: row.interactivePrompt } : {})
        },
        worktreeId: row.worktreeId,
        ...(row.orchestration?.taskTitle ? { taskTitle: row.orchestration.taskTitle } : {}),
        ...(title ? { title } : {})
      }
    ]
  })
  const pairedHanded = await (host.pairedHandedAgents?.(bot) ?? Promise.resolve([])).catch(
    (error: unknown) => {
      console.error('[bots] failed to read paired handed workspaces for Activity:', error)
      return []
    }
  )
  return [...localHanded, ...pairedHanded]
}
