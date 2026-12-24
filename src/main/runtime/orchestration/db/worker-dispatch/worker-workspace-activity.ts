import { WORKER_SETTLED_STATE_SET } from '../../terminal-authority/release/worker-terminal-ownership'
import type { WorkerDispatchState } from '../orchestration-records'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { OrchestrationWorkerWorkspaceState } from '../../../../../shared/orchestration/workers/worker-workspace-activity'
import { WORKER_DISPATCH_WORKTREE_EXPR } from './worker-created-worktrees'

type WorkerWorkspaceStateRow = {
  worktree_id: string
  state: WorkerDispatchState
}

type ActiveWorkerStarterRow = {
  worktree_id: string
  state: WorkerDispatchState
  creator_orca_session_id: string
}

export type WorkerStarterRecords = {
  getRecord: (sessionId: string) => { location: { workspaceId: string } } | null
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

/** Workspaces with an active worker started from a chat in a folder workspace, mapped to that folder workspace. */
export function listActiveWorkerStarterHomes(
  db: OrchestrationDbConnection,
  records: WorkerStarterRecords | null
): Record<string, string> {
  if (!records) {
    return {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the query selects exactly these columns.
  const rows = db.db
    .prepare(
      `SELECT DISTINCT (${WORKER_DISPATCH_WORKTREE_EXPR}) AS worktree_id, w.state AS state,
              d.creator_orca_session_id AS creator_orca_session_id
         FROM worker_dispatches AS w
         JOIN dispatch_contexts AS d ON d.id = w.dispatch_id
        WHERE (${WORKER_DISPATCH_WORKTREE_EXPR}) IS NOT NULL
          AND d.creator_orca_session_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM federated_dispatches fd WHERE fd.dispatch_id = w.dispatch_id)`
    )
    .all() as ActiveWorkerStarterRow[]
  const homes: Record<string, string> = {}
  for (const row of rows) {
    if (WORKER_SETTLED_STATE_SET.has(row.state) || homes[row.worktree_id]) {
      continue
    }
    const home = records.getRecord(row.creator_orca_session_id)?.location.workspaceId
    if (home?.startsWith('folder:')) {
      homes[row.worktree_id] = home
    }
  }
  return homes
}
