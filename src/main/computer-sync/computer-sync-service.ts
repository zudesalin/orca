import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  COMPUTER_SYNC_POLL_INTERVAL_MS,
  COMPUTER_SYNC_WRITE_DEBOUNCE_MS,
  type ComputerSyncExchangeParams,
  type ComputerSyncExchangeResult,
  type ComputerSyncKind,
  type ComputerSyncStatus
} from '../../shared/computer-sync/computer-sync-protocol'
import { createComputerSyncAdapters } from './computer-sync-adapters'
import { runPeerExchangeRound, type PeerRoundContext } from './computer-sync-peer-round'
import { buildComputerSyncStatus } from './computer-sync-status'
import type { ComputerSyncServiceDeps } from './computer-sync-service-deps'
import { isCrossComputerSyncEnabled } from './computer-sync-service-deps'
import {
  startComputerSyncTriggers,
  type ComputerSyncTriggers
} from './computer-sync-service-triggers'
import type { ComputerSyncAdapter, SnapshotRecord } from './sync-adapter'
import { applyPending, pendingApplyRecords, pruneTombstones } from './sync-apply'
import { handleExchange } from './sync-exchange'
import { reconcileLocal, snapshotMap, type SnapshotEntry } from './sync-engine'
import {
  appendSyncLog,
  loadComputerSyncState,
  saveComputerSyncState,
  type ComputerSyncState
} from './sync-state'

export class ComputerSyncService {
  private state: ComputerSyncState | null = null
  private stateFile: string | null = null
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private lastSavedJson: string | null = null
  private adapters: Map<ComputerSyncKind, ComputerSyncAdapter> | null = null
  private exclusiveChain: Promise<unknown> = Promise.resolve()
  private active = false
  private timer: ReturnType<typeof setInterval> | null = null
  private triggers: ComputerSyncTriggers | null = null
  private retryAt = new Map<string, number>()
  private roundInFlight = false
  private roundPromise: Promise<void> | null = null
  private rerunRequested = false

  constructor(private readonly deps: ComputerSyncServiceDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  private log(line: string): void {
    if (this.deps.log) {
      this.deps.log(line)
    } else {
      console.log(`[computer-sync] ${line}`)
    }
  }

  private settingsEnabled(): boolean {
    return isCrossComputerSyncEnabled(this.deps.store?.getSettings?.())
  }

  private adaptersMap(): Map<ComputerSyncKind, ComputerSyncAdapter> {
    return (this.adapters ??= createComputerSyncAdapters(this.deps.store, this.deps.paths, {
      sessionStore: this.deps.sessionStore,
      deviceName: () => this.deps.deviceName?.() ?? hostname().slice(0, 80)
    }))
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) {
      return
    }
    if (!this.loadPromise) {
      this.loadPromise = (async () => {
        const file = join(this.deps.paths.profileDirectory(), 'computer-sync', 'state.json')
        const { state } = await loadComputerSyncState(
          file,
          this.deps.deviceName?.() ?? hostname().slice(0, 80)
        )
        this.state = state
        this.stateFile = file
        this.loaded = true
      })().catch((error: unknown) => {
        this.loadPromise = null
        throw error
      })
    }
    await this.loadPromise
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.exclusiveChain.then(task, task)
    this.exclusiveChain = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async persist(): Promise<void> {
    if (!this.state || !this.stateFile) {
      return
    }
    const json = JSON.stringify(this.state)
    if (json === this.lastSavedJson) {
      return
    }
    await saveComputerSyncState(this.stateFile, this.state)
    this.lastSavedJson = json
  }

  private async collectSnapshot(): Promise<Map<string, SnapshotEntry>> {
    const records: SnapshotRecord[] = []
    for (const adapter of this.adaptersMap().values()) {
      records.push(...(await adapter.snapshot()))
    }
    return snapshotMap(records)
  }

  start(): void {
    if (this.active) {
      return
    }
    this.active = true
    void this.ensureLoaded()
      .then(() => {
        if (!this.active) {
          return
        }
        this.attachTriggers()
        void this.syncNow(true).catch((error: unknown) => {
          this.log(`initial sync failed: ${error instanceof Error ? error.message : String(error)}`)
        })
      })
      .catch((error: unknown) => {
        this.log(
          `failed to load sync state: ${error instanceof Error ? error.message : String(error)}`
        )
      })
    const intervalMs = this.deps.pollIntervalMs ?? COMPUTER_SYNC_POLL_INTERVAL_MS
    this.timer = setInterval(() => {
      void this.syncNow(false).catch(() => undefined)
    }, intervalMs)
    this.timer.unref?.()
  }

  private attachTriggers(): void {
    this.triggers?.dispose()
    this.triggers = startComputerSyncTriggers({
      store: this.deps.store,
      transport: this.deps.transport,
      isActive: () => this.active,
      writeDebounceMs: this.deps.writeDebounceMs ?? COMPUTER_SYNC_WRITE_DEBOUNCE_MS,
      onRetryReset: (environmentId) => {
        if (environmentId) {
          this.retryAt.delete(environmentId)
        }
      },
      onSyncNow: () => {
        void this.syncNow(true).catch(() => undefined)
      }
    })
  }

  stop(): void {
    this.active = false
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    this.triggers?.dispose()
    this.triggers = null
    this.retryAt.clear()
  }

  /** Runs a sync round. Manual callers pass force=true to ignore peer failure backoff. */
  async syncNow(force = true): Promise<ComputerSyncStatus> {
    await this.ensureLoaded()
    if (!this.settingsEnabled()) {
      return this.getStatus()
    }
    if (this.roundInFlight) {
      this.rerunRequested = true
      await this.roundPromise
      return this.getStatus()
    }
    this.roundInFlight = true
    this.roundPromise = this.runRoundOnce(force)
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error)
        this.log(`round failed: ${message}`)
      })
      .finally(() => {
        this.roundInFlight = false
        this.roundPromise = null
        if (this.rerunRequested && this.active) {
          this.rerunRequested = false
          void this.syncNow(true).catch(() => undefined)
        }
      })
    await this.roundPromise
    return this.getStatus()
  }

  private async runRoundOnce(force: boolean): Promise<void> {
    if (!this.settingsEnabled()) {
      return
    }
    await this.ensureLoaded()
    const now = this.now()

    let snapshot: Map<string, SnapshotEntry> | null = null
    try {
      snapshot = await this.collectSnapshot()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.exclusive(async () => {
        if (!this.state) {
          return
        }
        appendSyncLog(this.state, 'error', `Reading local data failed: ${message}`, now)
        await this.persist()
      })
    }
    if (snapshot) {
      await this.exclusive(async () => {
        if (!this.state) {
          return
        }
        reconcileLocal(this.state, snapshot, now)
        pruneTombstones(this.state, now)
        await this.persist()
      })
    }
    await this.exclusive(async () => {
      if (!this.state) {
        return
      }
      if (pendingApplyRecords(this.state).length === 0) {
        return
      }
      await applyPending(this.state, this.adaptersMap(), now)
      await this.persist()
    })

    const transport = this.deps.transport()
    if (!transport?.list) {
      return
    }
    let environments: readonly { environmentId: string; name: string }[]
    try {
      environments = await transport.list()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await this.exclusive(async () => {
        if (!this.state) {
          return
        }
        appendSyncLog(this.state, 'error', `Listing paired computers failed: ${message}`, now)
        await this.persist()
      })
      return
    }
    for (const environment of environments) {
      if (!force && (this.retryAt.get(environment.environmentId) ?? 0) > this.now()) {
        continue
      }
      await runPeerExchangeRound(
        this.peerRoundContext(),
        transport,
        environment.environmentId,
        environment.name
      )
    }
  }

  private peerRoundContext(): PeerRoundContext {
    return {
      getState: () => this.state,
      exclusive: <T>(task: () => Promise<T>) => this.exclusive(task),
      persist: () => this.persist(),
      adapters: () => this.adaptersMap(),
      now: () => this.now(),
      log: (line) => this.log(line),
      retryAt: this.retryAt
    }
  }

  private requireState(): ComputerSyncState {
    if (!this.state) {
      throw new Error('computer_sync_not_loaded')
    }
    return this.state
  }

  /** Wire handler for `orchestration.computerSyncExchange` from a paired computer. */
  async handleExchange(params: ComputerSyncExchangeParams): Promise<ComputerSyncExchangeResult> {
    if (!this.settingsEnabled()) {
      throw new Error('computer_sync_disabled')
    }
    await this.ensureLoaded()
    return this.exclusive(async () => {
      const state = this.requireState()
      const now = this.now()
      const result = handleExchange(state, params, now)
      await applyPending(state, this.adaptersMap(), now)
      await this.persist()
      return result
    })
  }

  async getStatus(): Promise<ComputerSyncStatus> {
    await this.ensureLoaded()
    return buildComputerSyncStatus(this.state, {
      enabled: this.settingsEnabled(),
      available: this.deps.transport() !== null,
      syncing: this.roundInFlight
    })
  }
}
