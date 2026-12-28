import { join } from 'node:path'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import { botsRootFolder } from '../../bots/workspaces/bot-home'
import { botItemsStoreFile } from '../../bots/items/bot-items-input'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { OrchestrationEnvironmentTransport } from '../orchestration/federation/environment-transport'
import { OrchestrationError } from '../orchestration/orchestration-error'
import type { ComputerSyncService } from '../../computer-sync/computer-sync-service'
import { isCrossComputerSyncEnabled } from '../../computer-sync/computer-sync-service-deps'
import { SessionArchiveStore } from '../../computer-sync/session-archive-store'
import type {
  ComputerSyncExchangeParams,
  ComputerSyncExchangeResult,
  ComputerSyncStatus
} from '../../../shared/computer-sync/computer-sync-protocol'
import type {
  SessionArchive,
  SessionArchiveSummary
} from '../../../shared/computer-sync/computer-sync-session'

export type RuntimeComputerSyncDeps = {
  getStore: () => RuntimeStore | null
  getTransport: () => OrchestrationEnvironmentTransport | null
}

const controllers = new WeakMap<object, RuntimeComputerSync>()

/** Lazily loads the sync service graph only when the switch is on or status is requested. */
export class RuntimeComputerSync {
  private service: ComputerSyncService | undefined
  private loadPromise: Promise<ComputerSyncService> | undefined
  private generation = 0
  private sessionStore: SessionArchiveStore | undefined

  constructor(private readonly deps: RuntimeComputerSyncDeps) {}

  private profileDirectory(): string {
    return this.deps.getStore()?.getProfileStorageDirectory?.() ?? getProfileUserDataPath()
  }

  private sessionArchiveStore(): SessionArchiveStore {
    this.sessionStore ??= new SessionArchiveStore(
      join(this.profileDirectory(), 'computer-sync', 'sessions')
    )
    return this.sessionStore
  }

  private settingsEnabled(): boolean {
    return isCrossComputerSyncEnabled(this.deps.getStore()?.getSettings?.())
  }

  private loadService(): Promise<ComputerSyncService> {
    if (this.service) {
      return Promise.resolve(this.service)
    }
    const generation = this.generation
    this.loadPromise ??= import('../../computer-sync/computer-sync-service')
      .then(({ ComputerSyncService: Service }) => {
        const service = new Service({
          store: this.deps.getStore(),
          transport: this.deps.getTransport,
          sessionStore: this.sessionArchiveStore(),
          paths: {
            profileDirectory: () => this.profileDirectory(),
            botsRoot: () => botsRootFolder(),
            botItemsFile: () => botItemsStoreFile(getProfileUserDataPath()),
            agentSessionDbFile: () => join(getProfileUserDataPath(), 'agent-session-domain.db')
          }
        })
        if (this.generation === generation) {
          this.service = service
        }
        return service
      })
      .catch((error: unknown) => {
        this.loadPromise = undefined
        throw error
      })
    return this.loadPromise
  }

  setEnabled(enabled: boolean): void {
    if (!enabled) {
      this.generation += 1
      this.loadPromise = undefined
      this.service?.stop()
      return
    }
    const generation = this.generation
    void this.loadService()
      .then((service) => {
        if (this.generation === generation && this.settingsEnabled()) {
          service.start()
        }
      })
      .catch((error: unknown) => {
        console.warn('[computer-sync] failed to load service:', error)
      })
  }

  async listSessions(): Promise<SessionArchiveSummary[]> {
    return this.sessionArchiveStore().listSummaries()
  }

  async readSession(sessionId: string): Promise<SessionArchive | null> {
    return this.sessionArchiveStore().readArchive(sessionId)
  }

  async getStatus(): Promise<ComputerSyncStatus> {
    const service = await this.loadService()
    return service.getStatus()
  }

  async syncNow(): Promise<ComputerSyncStatus> {
    const service = await this.loadService()
    if (this.settingsEnabled()) {
      service.start()
    }
    return service.syncNow(true)
  }

  async handleExchange(params: ComputerSyncExchangeParams): Promise<ComputerSyncExchangeResult> {
    if (!this.settingsEnabled()) {
      throw new OrchestrationError(
        'computer_sync_disabled',
        'Cross-computer sync is turned off on this computer.'
      )
    }
    const service = await this.loadService()
    service.start()
    try {
      return await service.handleExchange(params)
    } catch (error) {
      if (error instanceof Error && error.message === 'computer_sync_loop') {
        throw new OrchestrationError(
          'computer_sync_loop',
          'A computer cannot sync with itself. Pair a different Orca computer.'
        )
      }
      throw error
    }
  }
}

/** Attaches the controller once per runtime and follows the cross-computer sync setting. */
export function attachRuntimeComputerSync(
  runtime: object,
  transport: OrchestrationEnvironmentTransport | null
): RuntimeComputerSync {
  const existing = controllers.get(runtime)
  if (existing) {
    return existing
  }
  // SAFETY: Runtime store field; fakes without one simply keep sync disabled.
  const store = (runtime as { store?: RuntimeStore | null }).store ?? null
  const controller = new RuntimeComputerSync({
    getStore: () => store,
    getTransport: () => transport
  })
  controllers.set(runtime, controller)
  controller.setEnabled(isCrossComputerSyncEnabled(store?.getSettings?.()))
  store?.onSettingsChanged?.((updates) => {
    if (updates.crossComputerSyncEnabled !== undefined) {
      controller.setEnabled(isCrossComputerSyncEnabled(store.getSettings()))
    }
  })
  return controller
}

function runtimeComputerSync(runtime: object): RuntimeComputerSync {
  const controller = controllers.get(runtime)
  if (!controller) {
    throw new Error('computer_sync_not_attached')
  }
  return controller
}

export function getRuntimeComputerSyncStatus(runtime: object): Promise<ComputerSyncStatus> {
  return runtimeComputerSync(runtime).getStatus()
}

export function triggerRuntimeComputerSyncNow(runtime: object): Promise<ComputerSyncStatus> {
  return runtimeComputerSync(runtime).syncNow()
}

export function handleRuntimeComputerSyncExchange(
  runtime: object,
  params: ComputerSyncExchangeParams
): Promise<ComputerSyncExchangeResult> {
  return runtimeComputerSync(runtime).handleExchange(params)
}

export function listRuntimeComputerSyncSessions(runtime: object): Promise<SessionArchiveSummary[]> {
  return runtimeComputerSync(runtime).listSessions()
}

export function readRuntimeComputerSyncSession(
  runtime: object,
  sessionId: string
): Promise<SessionArchive | null> {
  return runtimeComputerSync(runtime).readSession(sessionId)
}
