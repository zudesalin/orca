import { WORKER_SETTLED_STATE_SET } from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { OrchestrationWorkerWorkspaceState } from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

type WorkerWorkspaceStateRow = {
  worktree_id: string
  state: WorkerDispatchState
}

/** Per workspace with worker dispatches: `settled` when every dispatch settled, `active` while any runs or is unknown. */
export function listWorkerWorkspaceActivity(
  db: OrchestrationDbConnection,
  workspaceIds: readonly string[]
): Record<string, OrchestrationWorkerWorkspaceState> {
  const ids = [...new Set(workspaceIds)]
  if (ids.length === 0) {
    return {}
  }
  const workspaceJson = JSON.stringify(ids)
  // Both tables hold a workspace's dispatches: local workers in worker_dispatches, paired-host ones in remote_dispatch_attachments.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT target.value AS worktree_id, w.state AS state
         FROM json_each(?) AS target
         CROSS JOIN worker_dispatches AS w
           ON (${WORKER_DISPATCH_WORKTREE_EXPR}) = target.value
        WHERE NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)
       UNION ALL
       SELECT target.value AS worktree_id, r.state AS state
         FROM json_each(?) AS target
         CROSS JOIN remote_dispatch_attachments AS r
           ON r.worktree_id = target.value`
    )
    .all(workspaceJson, workspaceJson) as WorkerWorkspaceStateRow[]
  const states = new Map<string, OrchestrationWorkerWorkspaceState>()
  for (const row of rows) {
    const active = !WORKER_SETTLED_STATE_SET.has(row.state)
    if (active || !states.has(row.worktree_id)) {
      states.set(row.worktree_id, active ? 'active' : 'settled')
    }
  }
  return Object.fromEntries(states)
}
