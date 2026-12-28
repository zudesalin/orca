// The owner hands a workspace to a bot (Hand to bot…): what Orca tells the bot, and what its chat shows.
import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { TOOK_OVER_GOAL_HEADING, TOOK_OVER_TURN_PREFIX } from '../../native-chat/took-over-notice'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../text/surrogate-safe-text-slice'
import { splitWorktreeIdForFilesystem } from '../../worktree/id'

export const BOT_TAKE_OVER_GOAL_MAX = 4_000
export const BOT_TAKE_OVER_CONTEXT_MAX = 40_000
export const BOT_TAKE_OVER_CONTEXT_HEADING = 'Saved session context:\n\n'
export const BOT_TAKE_OVER_WORKER_SPEC_MAX = 8_000
export const BOT_TAKE_OVER_WORKER_NOTE_MAX = 4_000

const CONTEXT_ELLIPSIS = '\n\n\u2026(truncated)\u2026\n\n'

const Name = lazyZodSchema(() => z.string().trim().min(1).max(200))

export const BotTakeOverSchema = lazyZodSchema(() =>
  z.object({
    workspace: z.object({
      id: z.string().min(1),
      name: Name,
      project: Name.optional(),
      /** The paired computer it runs on, by the name the owner sees; absent on this computer. */
      computer: Name.optional(),
      /** Its environment id, for `--environment` on a paired computer. */
      environment: z.string().min(1).optional()
    }),
    /** Its agents, as the sidebar card names them ("Codex"); they keep running and work for the bot. */
    agents: z.array(Name).max(50),
    /** What the owner wants done with it, in their words; absent, the bot asks. */
    goal: z.string().trim().min(1).max(BOT_TAKE_OVER_GOAL_MAX).optional(),
    /** Saved session context to continue the work from; absent, the bot starts from the goal. */
    context: z.string().trim().min(1).max(BOT_TAKE_OVER_CONTEXT_MAX).optional(),
    /** Delivers the hand-off into the bot's Home chat (main) while the workspace stays where it is. */
    handOffToMain: z.literal(true).optional(),
    /** A worker handed over with its workspace: what it was doing and where the work stands. */
    worker: z
      .object({
        dispatchId: z.string().min(1).max(200),
        title: Name,
        agent: Name.optional(),
        state: z.string().max(40).optional(),
        branch: Name.optional(),
        spec: z.string().trim().min(1).max(BOT_TAKE_OVER_WORKER_SPEC_MAX).optional(),
        progress: z.string().trim().min(1).max(BOT_TAKE_OVER_WORKER_NOTE_MAX).optional(),
        summary: z.string().trim().min(1).max(BOT_TAKE_OVER_WORKER_NOTE_MAX).optional()
      })
      .optional()
  })
)

export type BotTakeOver = z.infer<typeof BotTakeOverSchema>

/** Keeps the start and end of oversized context inside the schema bound. */
export function boundBotTakeOverContext(
  value: string,
  maxChars: number = BOT_TAKE_OVER_CONTEXT_MAX
): string {
  const trimmed = value.trim()
  if (trimmed.length <= maxChars) {
    return trimmed
  }
  const room = maxChars - CONTEXT_ELLIPSIS.length
  if (room <= 0) {
    return sliceAtCodeUnitLimit(trimmed, maxChars)
  }
  const head = sliceAtCodeUnitLimit(trimmed, Math.ceil(room / 2))
  return `${head}${CONTEXT_ELLIPSIS}${sliceTailAtCodeUnitLimit(trimmed, room - head.length)}`
}

/** Sends saved session context where the host takes it; older hosts get it as the bounded goal. */
export function withBotTakeOverContext(
  takeOver: BotTakeOver,
  context: string | null | undefined,
  hostSupportsContext: boolean
): BotTakeOver {
  const trimmed = context?.trim()
  if (!trimmed) {
    return takeOver
  }
  if (hostSupportsContext) {
    return { ...takeOver, context: boundBotTakeOverContext(trimmed) }
  }
  const { context: _dropped, ...rest } = takeOver
  const goal = [takeOver.goal?.trim(), trimmed].filter(Boolean).join('\n\n')
  return { ...rest, goal: boundBotTakeOverContext(goal, BOT_TAKE_OVER_GOAL_MAX) }
}

/** The bot's one-line answer when no goal came with the workspace. */
export function botTakeOverAskLine(takeOver: Pick<BotTakeOver, 'workspace' | 'agents'>): string {
  const count = takeOver.agents.length
  const agents = count === 0 ? '' : ` (${count} ${count === 1 ? 'agent' : 'agents'})`
  return `I've taken over ${takeOver.workspace.name}${agents}. What should I do with it?`
}

/** Orca's turn to the bot: the hand-over as context, then what to do now. The chat draws it as a
 *  divider (and the goal as the owner's words), never as this text. */
export function botTakeOverKickoff(takeOver: BotTakeOver): string {
  const { workspace, agents, goal, context, worker, handOffToMain } = takeOver
  const moved = handOffToMain !== true
  const workspacePath = splitWorktreeIdForFilesystem(workspace.id)?.worktreePath
  const where = [
    `id:${workspace.id}`,
    ...(workspace.project ? [`project ${workspace.project}`] : []),
    ...(workspace.environment
      ? [
          `on the paired computer${workspace.computer ? ` ${workspace.computer}` : ''} (environment ${workspace.environment})`
        ]
      : [])
  ].join(', ')
  const filePaths = workspacePath?.trim()
    ? `Its path is ${workspacePath}; use full paths under it when pointing at its files (relative paths resolve against your home folder).`
    : 'Use full paths when pointing at its files (relative paths resolve against your home folder).'
  const team =
    agents.length === 0
      ? 'It has no agents open.'
      : moved
        ? `Its agents keep running and now work for you: ${agents.join(', ')}. \`orca worktree ps --json\` gives each one's handle.`
        : `Its agents stay where they are: ${agents.join(', ')}. \`orca worktree ps --json\` gives each one's handle.`
  const placement = moved
    ? "Orca already moved it under your home, so don't move it."
    : "Orca left it where it is, so don't move it."
  const lines = [
    `${TOOK_OVER_TURN_PREFIX}${workspace.name} (${where}). ${placement} ${filePaths} ${team}]`
  ]
  if (worker) {
    lines.push(...botTakeOverWorkerLines(worker))
  }
  if (context) {
    lines.push(
      'Your owner handed it over with the saved session context below. Use it to continue the work without asking what to do first.',
      `${BOT_TAKE_OVER_CONTEXT_HEADING}${context}`
    )
    if (goal) {
      lines.push(`${TOOK_OVER_GOAL_HEADING}${goal}`)
    }
    return lines.join('\n\n')
  }
  if (!goal) {
    lines.push(
      `Your owner gave no goal for it yet. Run no commands and don't contact its agents. Reply with exactly this one line and nothing else, then wait: "${botTakeOverAskLine(takeOver)}"`
    )
    return lines.join('\n\n')
  }
  lines.push(
    agents.length === 0
      ? 'With no agent to ask, read its pull request and commits to see where things stand.'
      : 'Ask each of its agents where things stand, as step 2 of "Take over a workspace" in `orca skills get orca-cli --reference takeover` says.',
    'Then tell your owner in a few lines where things stand, and start on what they asked.',
    `${TOOK_OVER_GOAL_HEADING}${goal}`
  )
  return lines.join('\n\n')
}

/** What the target bot needs to pick up a worker handed over with its workspace. */
export type BotTakeOverWorker = NonNullable<BotTakeOver['worker']>

function botTakeOverWorkerLines(worker: BotTakeOverWorker): string[] {
  const details = [worker.agent, worker.state ? `state: ${worker.state}` : ''].filter(Boolean)
  const who = details.length ? ` (${details.join(', ')})` : ''
  const lines = [`Its worker "${worker.title}"${who} was handed over with it.`]
  if (worker.branch) {
    lines.push(`Its branch is ${worker.branch}.`)
  }
  if (worker.progress) {
    lines.push(`Its latest progress note: ${worker.progress}`)
  }
  if (worker.spec) {
    lines.push(`What it was asked to do:\n\n${worker.spec}`)
  }
  if (worker.summary) {
    lines.push(`What it last reported:\n\n${worker.summary}`)
  }
  return lines
}
