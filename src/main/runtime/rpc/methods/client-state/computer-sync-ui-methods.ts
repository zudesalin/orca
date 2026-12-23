import { defineMethod } from '../../core'
import {
  getRuntimeComputerSyncStatus,
  listRuntimeComputerSyncSessions,
  readRuntimeComputerSyncSession,
  triggerRuntimeComputerSyncNow
} from '../../../computer-sync/runtime-computer-sync'
import {
  ComputerSyncSessionParams,
  type ComputerSyncSessionListResult,
  type ComputerSyncSessionResult
} from '../../../../../shared/computer-sync/computer-sync-session'

export const COMPUTER_SYNC_UI_METHODS = [
  defineMethod({
    name: 'computerSync.status',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => getRuntimeComputerSyncStatus(runtime)
  }),
  defineMethod({
    name: 'computerSync.syncNow',
    permission: 'settings-write',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => triggerRuntimeComputerSyncNow(runtime)
  }),
  defineMethod({
    name: 'computerSync.sessions',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }): Promise<ComputerSyncSessionListResult> => ({
      sessions: await listRuntimeComputerSyncSessions(runtime)
    })
  }),
  defineMethod({
    name: 'computerSync.session',
    permission: 'workspace',
    share: 'not-shared',
    params: ComputerSyncSessionParams,
    handler: async (params, { runtime }): Promise<ComputerSyncSessionResult> => ({
      session: await readRuntimeComputerSyncSession(runtime, params.sessionId)
    })
  })
]
