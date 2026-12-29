// A worker a bot starts from one of its chats follows that chat's current model and effort.
import { isTuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent-config'
import { isBotGroupMemberSession } from '../../../../../../../../shared/bots/groups/bot-group'
import type { StructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { isInBotHome } from '../../../../../../../bots/workspaces/bot-home-membership'
import type { RuntimeBotsPart } from '../../../../../../agent-session/runtime-bots-part'
import type { ChatHostRuntime } from '../../../../../../session-tabs/chat/structured-chat-host-contract'
import {
  sessionCallerOf,
  type OrchestrationEntryCaller
} from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import type { WorkerStartInput } from '../worker-start-input'

type BotChatRuntime = ChatHostRuntime & { parts: { bots: Pick<RuntimeBotsPart, 'records'> } }

export type BotChatLaunchDefaults = {
  params: WorkerStartInput
  /** True when model/effort were defaulted from a bot chat's current selection. */
  chatDefaulted: boolean
}

const nonEmptyOption = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined

type ChatLaunchSelection = { provider: string; model: string; effort?: string }

function readChatLaunchSelection(
  host: StructuredAgentSessionHost,
  sessionId: string
): ChatLaunchSelection | null {
  try {
    const store = host.deps?.store
    if (!store || store.isSessionUnreadable?.(sessionId)) {
      return null
    }
    const record = store.getRecord(sessionId)
    const model = nonEmptyOption(record?.options?.model)
    if (!record || !model) {
      return null
    }
    const effort = nonEmptyOption(record.options?.effort)
    return { provider: record.provider, model, ...(effort ? { effort } : {}) }
  } catch {
    return null
  }
}

async function resolveBotChatLaunchDefaults(args: {
  runtime: BotChatRuntime
  caller: OrchestrationEntryCaller | undefined
  params: WorkerStartInput
  reopensTerminal?: true
}): Promise<BotChatLaunchDefaults> {
  const { params } = args
  const unchanged: BotChatLaunchDefaults = { params, chatDefaulted: false }
  if (
    !params.agent ||
    !isTuiAgent(params.agent) ||
    params.model ||
    params.terminal ||
    params.inheritedLaunchPreferences ||
    args.reopensTerminal
  ) {
    return unchanged
  }
  const session = sessionCallerOf(args.caller)
  if (!session || !args.runtime.parts.bots.records.enabled()) {
    return unchanged
  }
  // Group members run in their bot's home folder too, but keep the check for rooms elsewhere.
  if (
    !isBotGroupMemberSession(session.sessionId) &&
    !isInBotHome(args.runtime.parts.bots.records, session)
  ) {
    return unchanged
  }
  let host = getStructuredAgentSessionHost()
  if (!host) {
    await args.runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
    host = getStructuredAgentSessionHost()
  }
  if (!host) {
    return unchanged
  }
  const selection = readChatLaunchSelection(host, session.sessionId)
  if (!selection || selection.provider !== params.agent) {
    return unchanged
  }
  const effort = params.effort ?? selection.effort
  return {
    params: {
      ...params,
      model: selection.model,
      ...(effort ? { effort } : {}),
      inheritedLaunchPreferences: true
    },
    chatDefaulted: true
  }
}

/** Uses the initiating bot chat's current model and effort when the caller named no model. */
export async function applyBotChatLaunchDefaults(args: {
  runtime: BotChatRuntime
  caller: OrchestrationEntryCaller | undefined
  params: WorkerStartInput
  reopensTerminal?: true
}): Promise<BotChatLaunchDefaults> {
  try {
    return await resolveBotChatLaunchDefaults(args)
  } catch (error) {
    console.warn('[orchestration] could not read the bot chat launch model', error)
    return { params: args.params, chatDefaulted: false }
  }
}
