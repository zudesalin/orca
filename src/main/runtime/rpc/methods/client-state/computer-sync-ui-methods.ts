import { defineMethod } from '../../core'
import {
  getRuntimeComputerSyncStatus,
  triggerRuntimeComputerSyncNow
} from '../../../computer-sync/runtime-computer-sync'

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
  })
]
