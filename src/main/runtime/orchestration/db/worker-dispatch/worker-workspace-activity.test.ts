import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import {
  listActiveWorkerStarterHomes,
  listWorkerWorkspaceActivity,
  type WorkerStarterRecords
} from './worker-workspace-activity'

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

  function insertStarterContext(
    db: OrchestrationDb,
    dispatchId: string,
    creatorSessionId: string | null
  ): void {
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, creator_orca_session_id)
         VALUES (?, 'task', ?)`
      )
      .run(dispatchId, creatorSessionId)
  }

  function starterRecords(locations: Record<string, string>): WorkerStarterRecords {
    return {
      getRecord: vi.fn((sessionId: string) => {
        const workspaceId = locations[sessionId]
        return workspaceId ? { location: { workspaceId } } : null
      })
    }
  }

  it('maps active workers started from a chat to their folder workspace, skipping settled and unattributed ones', () => {
    const db = openDb()
    insertLocal(db, 'active-cli', 'ready', 'ws-active')
    insertStarterContext(db, 'active-cli', 'chat-home')
    insertLocal(db, 'settled-cli', 'succeeded', 'ws-settled')
    insertStarterContext(db, 'settled-cli', 'chat-home')
    insertLocal(db, 'resolved-cli', 'starting', null, 'ws-resolved')
    insertStarterContext(db, 'resolved-cli', 'chat-home')
    insertLocal(db, 'mixed-settled', 'succeeded', 'ws-mixed')
    insertStarterContext(db, 'mixed-settled', 'chat-home')
    insertLocal(db, 'mixed-active', 'stopping', 'ws-mixed')
    insertStarterContext(db, 'mixed-active', 'chat-home')
    insertLocal(db, 'worktree-chat', 'ready', 'ws-worktree-chat')
    insertStarterContext(db, 'worktree-chat', 'chat-worktree')
    insertLocal(db, 'no-creator', 'ready', 'ws-no-creator')
    insertStarterContext(db, 'no-creator', null)
    insertLocal(db, 'unknown-chat', 'ready', 'ws-unknown-chat')
    insertStarterContext(db, 'unknown-chat', 'chat-missing')
    insertLocal(db, 'mirrored', 'ready', 'ws-mirrored')
    insertStarterContext(db, 'mirrored', 'chat-home')
    db.db
      .prepare(
        `INSERT INTO federated_dispatches
           (dispatch_id, environment_id, environment_name, peer_fingerprint)
         VALUES ('mirrored', 'env-1', 'server', 'fp')`
      )
      .run()

    const records = starterRecords({
      'chat-home': 'folder:home-ws',
      'chat-worktree': 'repo-1::/tmp/worktree'
    })
    expect(listActiveWorkerStarterHomes(db, records)).toEqual({
      'ws-active': 'folder:home-ws',
      'ws-resolved': 'folder:home-ws',
      'ws-mixed': 'folder:home-ws'
    })
    expect(listActiveWorkerStarterHomes(db, null)).toEqual({})
  })
})
