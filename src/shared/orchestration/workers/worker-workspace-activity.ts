/** Whether bot-created workspaces still have an active worker; absent ones have no worker run. */
export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD =
  'orchestration.workerWorkspaceActivity'
export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_MAX = 200

export type OrchestrationWorkerWorkspaceState = 'active' | 'settled'

export type OrchestrationWorkerWorkspaceActivityResult = {
  workspaces: Record<string, OrchestrationWorkerWorkspaceState>
}
