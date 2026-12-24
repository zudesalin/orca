import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

/** `orca bot group read`: a room member bot reads the recent messages of a room it belongs to. */
export const BOT_GROUP_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['bot', 'group', 'read'],
    summary: "Read the recent messages in a group room this bot's chat belongs to",
    usage:
      'orca bot group read [--group <id>] [--thread <id>] [--limit <n>] [--before <sequence>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'group', 'thread', 'limit', 'before'],
    notes: [
      "Run it from a bot's group room chat. It reads only rooms that bot is currently a member of; the default is that chat's room.",
      'Messages come oldest first, with each one’s sequence, time and sender, newest limited by --limit (default 20, at most 50).',
      'When older messages exist, repeat with --before and the sequence it prints. Long messages may be shortened; group commands are left out.'
    ]
  }
]
