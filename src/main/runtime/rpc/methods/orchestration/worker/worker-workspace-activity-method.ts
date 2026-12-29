import {
  ORCHESTRATION_BOT_WORKER_HOMES_METHOD,
  ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD,
  type OrchestrationBotWorkerHomesResult,
  type OrchestrationWorkerWorkspaceActivityResult
} from '../../../../../../shared/orchestration/workers/worker-workspace-activity'
import { BotWorkerHomesParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-bot-worker-homes-params'
import { WorkerWorkspaceActivityParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-workspace-activity-params'
import {
  listActiveWorkerStarterHomes,
  listWorkerWorkspaceActivity
} from '../../../../orchestration/db/worker-dispatch/worker-workspace-activity'
import { readAgentSessionRecordStore } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'

export const ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHODS = [
  defineOrchestrationMethod({
    name: ORCHESTRATION_WORKER_WORKSPACE_ACTIVITY_METHOD,
    // Only the worker dispatches this host owns decide whether a worker workspace is still running.
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: WorkerWorkspaceActivityParams,
    handler: (params, { runtime }): OrchestrationWorkerWorkspaceActivityResult => ({
      workspaces: listWorkerWorkspaceActivity(
        runtime.parts.orchestration.getOrchestrationDb(),
        params.workspaces
      )
    })
  }),
  defineOrchestrationMethod({
    name: ORCHESTRATION_BOT_WORKER_HOMES_METHOD,
    // Only the dispatches this host owns name the Home their worker's chat started in.
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'reads', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: BotWorkerHomesParams,
    handler: (_params, { runtime }): OrchestrationBotWorkerHomesResult => ({
      homes: listActiveWorkerStarterHomes(
        runtime.parts.orchestration.getOrchestrationDb(),
        readAgentSessionRecordStore()
      )
    })
  })
]
