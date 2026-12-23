import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrchestrationEnvironmentTransport } from '../runtime/orchestration/federation/environment-transport'
import type { ComputerSyncPathResolvers } from './computer-sync-adapters'
import type { SessionArchiveStore } from './session-archive-store'

export type ComputerSyncServiceDeps = {
  store: RuntimeStore | null
  transport: () => OrchestrationEnvironmentTransport | null
  paths: ComputerSyncPathResolvers
  sessionStore: SessionArchiveStore
  deviceName?: () => string
  now?: () => number
  log?: (line: string) => void
  pollIntervalMs?: number
  writeDebounceMs?: number
}

/** Settings live in the store's global record; the key is not part of every narrow store contract. */
export function isCrossComputerSyncEnabled(settings: object | undefined): boolean {
  return (
    settings !== undefined &&
    'crossComputerSyncEnabled' in settings &&
    settings.crossComputerSyncEnabled === true
  )
}
