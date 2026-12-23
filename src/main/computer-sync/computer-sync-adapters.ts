import type { ComputerSyncKind } from '../../shared/computer-sync/computer-sync-protocol'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ComputerSyncAdapter } from './sync-adapter'
import { createBotSyncAdapter } from './bot-sync-adapter'
import { createBotHomeSyncAdapter } from './bot-home-sync-adapter'
import { createBotItemsSyncAdapter } from './bot-items-sync-adapter'
import { createProjectSyncAdapter } from './project-sync-adapter'
import { createSettingsSyncAdapter } from './settings-sync-adapter'
import { createWorktreeSyncAdapter } from './worktree-sync-adapter'

export type ComputerSyncPathResolvers = {
  /** This profile's directory: computer-sync/state.json lives here. */
  profileDirectory: () => string
  botsRoot: () => string
  botItemsFile: () => string
}

export function createComputerSyncAdapters(
  store: RuntimeStore | null,
  paths: ComputerSyncPathResolvers
): Map<ComputerSyncKind, ComputerSyncAdapter> {
  const adapters: ComputerSyncAdapter[] = [
    createBotSyncAdapter({ store, botsRoot: paths.botsRoot }),
    createBotHomeSyncAdapter({ store, botsRoot: paths.botsRoot }),
    createProjectSyncAdapter(store),
    createWorktreeSyncAdapter(store),
    createSettingsSyncAdapter(store),
    createBotItemsSyncAdapter({ botItemsFile: paths.botItemsFile })
  ]
  return new Map(adapters.map((adapter) => [adapter.kind, adapter]))
}
