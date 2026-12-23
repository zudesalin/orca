import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { listWorkerWorkspaceActivity } from './worker-workspace-activity'

describe('listWorkerWorkspaceActivity', () => {
  const dbs: OrchestrationDb[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  function openDb(): OrchestrationDb {
    const db = new OrchestrationDb(':memory:')
    dbs.push(db)
    return db
  }

  function insertLocal(
    db: OrchestrationDb,
    dispatchId: string,
    state: string,
    worktreeId: string | null,
    resolvedWorktreeId?: string
  ): void {
    db.db
      .prepare(
        `INSERT INTO worker_dispatches (dispatch_id, state, worktree_id, start_options)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        dispatchId,
        state,
        worktreeId,
        resolvedWorktreeId === undefined ? '{}' : JSON.stringify({ resolvedWorktreeId })
      )
  }

  function insertRemote(
    db: OrchestrationDb,
    dispatchId: string,
    state: string,
    worktreeId: string
  ): void {
    db.db
      .prepare(
        `INSERT INTO remote_dispatch_attachments
           (dispatch_id, task_id, home_peer_fingerprint, runtime_epoch, state, worktree_id)
         VALUES (?, 'task', 'fp', 'epoch', ?, ?)`
      )
      .run(dispatchId, state, worktreeId)
  }

  it('classifies workspaces by all of their dispatches and omits workspaces without any', () => {
    const db = openDb()
    insertLocal(db, 'w-succeeded', 'succeeded', 'ws-succeeded')
    insertLocal(db, 'w-failed', 'failed', 'ws-failed')
    insertLocal(db, 'w-stopped', 'stopped', 'ws-stopped')
    insertLocal(db, 'w-abandoned', 'abandoned', 'ws-abandoned')
    insertLocal(db, 'w-ready', 'ready', 'ws-ready')
    insertLocal(db, 'w-starting', 'starting', 'ws-starting')
    insertLocal(db, 'w-stopping', 'stopping', 'ws-stopping')
    insertLocal(db, 'w-stop-unknown', 'stop_unknown', 'ws-stop-unknown')
    insertLocal(db, 'w-start-unknown', 'start_unknown', 'ws-start-unknown')

    expect(
      listWorkerWorkspaceActivity(db, [
        'ws-succeeded',
        'ws-failed',
        'ws-stopped',
        'ws-abandoned',
        'ws-ready',
        'ws-starting',
        'ws-stopping',
        'ws-stop-unknown',
        'ws-start-unknown',
        'ws-missing',
        'ws-succeeded'
      ])
    ).toEqual({
      'ws-succeeded': 'settled',
      'ws-failed': 'settled',
      'ws-stopped': 'settled',
      'ws-abandoned': 'settled',
      'ws-ready': 'active',
      'ws-starting': 'active',
      'ws-stopping': 'active',
      'ws-stop-unknown': 'active',
      'ws-start-unknown': 'active'
    })
  })

  it('keeps a workspace active while any of its dispatches is still running', () => {
    const db = openDb()
    insertLocal(db, 'w-1', 'succeeded', 'ws-mixed')
    insertLocal(db, 'w-2', 'ready', 'ws-mixed')
    insertLocal(db, 'w-3', 'succeeded', 'ws-two-settled')
    insertLocal(db, 'w-4', 'stopped', 'ws-two-settled')

    expect(listWorkerWorkspaceActivity(db, ['ws-mixed', 'ws-two-settled'])).toEqual({
      'ws-mixed': 'active',
      'ws-two-settled': 'settled'
    })
  })

  it('finds a dispatch by its start options resolved worktree id and includes remote attachments', () => {
    const db = openDb()
    insertLocal(db, 'w-resolved', 'failed', null, 'ws-resolved')
    insertRemote(db, 'r-1', 'succeeded', 'ws-remote')
    insertRemote(db, 'r-2', 'abandoned', 'ws-remote')
    insertRemote(db, 'r-3', 'starting', 'ws-remote-mixed')
    insertLocal(db, 'w-remote-mixed', 'succeeded', 'ws-remote-mixed')

    expect(
      listWorkerWorkspaceActivity(db, ['ws-resolved', 'ws-remote', 'ws-remote-mixed', 'ws-other'])
    ).toEqual({
      'ws-resolved': 'settled',
      'ws-remote': 'settled',
      'ws-remote-mixed': 'active'
    })
  })

  it('ignores federated dispatch mirrors and returns nothing for empty input', () => {
    const db = openDb()
    insertLocal(db, 'w-mirrored', 'succeeded', 'ws-mirrored')
    db.db
      .prepare(
        `INSERT INTO federated_dispatches
           (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES ('w-mirrored', 'env-1', 'server', 'fp')`
      )
      .run()

    expect(listWorkerWorkspaceActivity(db, ['ws-mirrored'])).toEqual({})
    expect(listWorkerWorkspaceActivity(db, [])).toEqual({})
  })
})
