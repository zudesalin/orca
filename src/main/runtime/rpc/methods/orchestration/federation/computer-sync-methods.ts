import type { RpcContext } from '../../../core'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { requireRuntimePairing } from './peer-mail-methods'
import { handleRuntimeComputerSyncExchange } from '../../../../computer-sync/runtime-computer-sync'
import {
  COMPUTER_SYNC_EXCHANGE_METHOD,
  ComputerSyncExchangeParams
} from '../../../../../../shared/computer-sync/computer-sync-protocol'

/** Whole-profile sync between paired Orca computers: one request/response carries both directions. */
export const ORCHESTRATION_COMPUTER_SYNC_METHODS = [
  defineOrchestrationMethod({
    name: COMPUTER_SYNC_EXCHANGE_METHOD,
    callers: { phone: 'refused', teammate: 'refused' },
    access: { kind: 'localOnly', targets: {} },
    permission: 'workspace',
    share: 'not-shared',
    params: ComputerSyncExchangeParams,
    handler: (params, ctx: RpcContext) => {
      requireRuntimePairing(ctx)
      return handleRuntimeComputerSyncExchange(ctx.runtime, params)
    }
  })
]
