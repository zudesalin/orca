import {
  BOT_GROUP_HISTORY_MAX_LIMIT,
  BOT_GROUP_ROOM_HISTORY_REFUSAL,
  type BotGroupRoomHistory
} from '../../shared/bots/groups/bot-group'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { callerChat } from '../automations/automation-caller-chat'
import { getOptionalPositiveIntegerFlag, getOptionalStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callBots } from './bot'

/** `orca bot group read` as text: the room, then its messages oldest first, with senders and times. */
export function formatBotGroupHistory(history: BotGroupRoomHistory): string {
  const heading = history.threadId
    ? `Group ${JSON.stringify(history.groupName)}, room ${JSON.stringify(history.roomName)}`
    : `Group ${JSON.stringify(history.groupName)}`
  const rows = history.entries.map((entry) => {
    const images = entry.images?.length ? ` [${entry.images.length} image(s)]` : ''
    const cut = entry.truncated ? ' (truncated)' : ''
    return `#${entry.sequence} ${entry.time} ${entry.sender}: ${entry.text}${images}${cut}`
  })
  return [
    heading,
    ...(rows.length > 0 ? rows : ['No messages.']),
    ...(history.hasEarlier && history.nextBeforeSequence !== undefined
      ? [`Older messages are available; repeat with --before ${history.nextBeforeSequence}.`]
      : []),
    ...(history.truncated ? ['Some message text was shortened.'] : [])
  ].join('\n')
}

export const BOT_GROUP_HANDLERS: Record<string, CommandHandler> = {
  'bot group read': async ({ flags, client, json }) => {
    const { callerSessionId } = callerChat()
    if (!callerSessionId) {
      throw new RuntimeClientError('invalid_argument', BOT_GROUP_ROOM_HISTORY_REFUSAL)
    }
    const groupId = getOptionalStringFlag(flags, 'group')
    const threadId = getOptionalStringFlag(flags, 'thread')
    if (threadId !== undefined && groupId === undefined) {
      throw new RuntimeClientError('invalid_argument', '--thread needs --group <group-id>')
    }
    const limit = getOptionalPositiveIntegerFlag(flags, 'limit')
    if (limit !== undefined && limit > BOT_GROUP_HISTORY_MAX_LIMIT) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--limit may be at most ${BOT_GROUP_HISTORY_MAX_LIMIT}`
      )
    }
    const beforeSequence = getOptionalPositiveIntegerFlag(flags, 'before')
    const botToken = readInjectedBotToken()
    const result = await callBots<BotGroupRoomHistory>(client, 'bots.groups.history', {
      callerSessionId,
      ...(botToken ? { botToken } : {}),
      ...(groupId !== undefined ? { groupId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(beforeSequence !== undefined ? { beforeSequence } : {})
    })
    printResult(result, json, formatBotGroupHistory)
  }
}
