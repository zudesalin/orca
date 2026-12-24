import {
  ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD,
  type OrchestrationWorkerWorkspaceActivityResult
} from '../../../../../../shared/orchestration/workers/worker-workspace-activity'
import { WorkerWorkspaceActivityParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-workspace-activity-params'
import { listWorkerWorkspaceActivity } from '../../../../orchestration/db/worker-dispatch/worker-workspace-activity'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHODS = [
  defineOrchestrationMethod({
    name: ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD,
    // Only the worker dispatches this host owns decide whether a worker workspace is still running.
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerWorkspaceActivityParams,
    handler: (params, { runtime }): OrchestrationWorkerWorkspaceActivityResult => ({
      workspaces: listWorkerWorkspaceActivity(runtime.getOrchestrationDb(), params.workspaces)
    })
  })
]
