// What Orca tells a bot about a workspace it takes over: where it is and who works there.
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BotTakeOver } from '../../../../../shared/bots/work/bot-take-over'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

type TakeOverSource = Pick<Worktree, 'id' | 'displayName' | 'repoId' | 'hostId'>
type TakeOverStore = {
  repos: readonly Pick<Repo, 'id' | 'displayName'>[]
  runtimeEnvironments: readonly { id: string; name?: string }[]
}

export function buildBotTakeOver(
  worktree: TakeOverSource,
  agentTypes: readonly string[],
  project: string | undefined,
  computer: string | undefined,
  environment: string | undefined
): BotTakeOver {
  return {
    workspace: {
      id: worktree.id,
      name: worktree.displayName,
      ...(project ? { project } : {}),
      ...(computer ? { computer } : {}),
      ...(environment ? { environment } : {})
    },
    agents: agentTypes.map((type) => formatAgentTypeLabel(type))
  }
}

export function botTakeOverForWorktree(
  store: TakeOverStore,
  worktree: TakeOverSource,
  agentTypes: readonly string[]
): BotTakeOver {
  const project = store.repos.find((repo) => repo.id === worktree.repoId)?.displayName
  const parsed = parseExecutionHostId(worktree.hostId)
  const environment = parsed?.kind === 'runtime' ? parsed.environmentId : undefined
  // A paired computer, by the name the owner gave it.
  const computer = environment
    ? store.runtimeEnvironments.find((entry) => entry.id === environment)?.name
    : undefined
  return buildBotTakeOver(worktree, agentTypes, project, computer, environment)
}
