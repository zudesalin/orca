import type { ComputerSyncKind } from '../../shared/computer-sync/computer-sync-protocol'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { ComputerSyncAdapter } from './sync-adapter'
import { createBotSyncAdapter } from './bot-sync-adapter'
import { createBotHomeSyncAdapter } from './bot-home-sync-adapter'
import { createBotItemsSyncAdapter } from './bot-items-sync-adapter'
import { createProjectSyncAdapter } from './project-sync-adapter'
import { createSessionSyncAdapter } from './session-sync-adapter'
import { createSettingsSyncAdapter } from './settings-sync-adapter'
import { createWorktreeSyncAdapter } from './worktree-sync-adapter'
import type { SessionArchiveStore } from './session-archive-store'

export type ComputerSyncPathResolvers = {
  /** This profile's directory: computer-sync/state.json lives here. */
  profileDirectory: () => string
  botsRoot: () => string
  botItemsFile: () => string
  /** This host's agent session journal database (chat records + journal). */
  agentSessionDbFile: () => string
}

export type ComputerSyncAdapterExtras = {
  sessionStore: SessionArchiveStore
  deviceName: () => string
}

export function createComputerSyncAdapters(
  store: RuntimeStore | null,
  paths: ComputerSyncPathResolvers,
  extras: ComputerSyncAdapterExtras
): Map<ComputerSyncKind, ComputerSyncAdapter> {
  const adapters: ComputerSyncAdapter[] = [
    createBotSyncAdapter({ store, botsRoot: paths.botsRoot }),
    createBotHomeSyncAdapter({ store, botsRoot: paths.botsRoot }),
    createProjectSyncAdapter(store),
    createWorktreeSyncAdapter(store),
    createSettingsSyncAdapter(store),
    createBotItemsSyncAdapter({ botItemsFile: paths.botItemsFile }),
    createSessionSyncAdapter({
      store,
      agentSessionDbFile: paths.agentSessionDbFile,
      sessionStore: extras.sessionStore,
      deviceName: extras.deviceName
    })
  ]
  return new Map(adapters.map((adapter) => [adapter.kind, adapter]))
}
