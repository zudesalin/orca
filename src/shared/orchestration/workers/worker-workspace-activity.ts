/** Whether bot-created workspaces still have an active worker; absent ones have no worker run. */
export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD =
  'orchestration.workerWorkspaceActivity'
export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX = 200

/** Active worker workspaces whose starter chat sits in a folder workspace (bot/group Home), by workspace id. */
export const ORCHESTRATION_BOT_WORKER_HOMES_METHOD = 'orchestration.botWorkerHomes'

export type OrchestrationWorkerWorkspaceState = 'active' | 'settled'

export type OrchestrationWorkerWorkspaceActivityResult = {
  workspaces: Record<string, OrchestrationWorkerWorkspaceState>
}

export type OrchestrationBotWorkerHomesResult = {
  homes: Record<string, string>
}
