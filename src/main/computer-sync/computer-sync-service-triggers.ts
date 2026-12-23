import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { OrchestrationEnvironmentTransport } from '../runtime/orchestration/federation/environment-transport'

export type ComputerSyncTriggerOptions = {
  store: RuntimeStore | null
  transport: () => OrchestrationEnvironmentTransport | null
  isActive: () => boolean
  writeDebounceMs: number
  onRetryReset: (environmentId?: string) => void
  onSyncNow: () => void
}

export type ComputerSyncTriggers = {
  dispose: () => void
}

/** Subscribes to store writes and paired-environment events for the lifetime of an enabled switch. */
export function startComputerSyncTriggers(
  options: ComputerSyncTriggerOptions
): ComputerSyncTriggers {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const unsubscribers: (() => void)[] = []
  const schedule = (): void => {
    if (!options.isActive()) {
      return
    }
    if (debounceTimer) {
      clearTimeout(debounceTimer)
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      options.onSyncNow()
    }, options.writeDebounceMs)
    debounceTimer.unref?.()
  }
  const syncNow = (environmentId?: string): void => {
    options.onRetryReset(environmentId)
    if (options.isActive()) {
      options.onSyncNow()
    }
  }
  const unsubscribeStore = options.store?.onStateWritten?.(() => {
    if (options.isActive()) {
      schedule()
    }
  })
  if (unsubscribeStore) {
    unsubscribers.push(unsubscribeStore)
  }
  const transport = options.transport()
  const onReady = transport?.onEnvironmentReady?.((environmentId) => syncNow(environmentId))
  if (onReady) {
    unsubscribers.push(onReady)
  }
  const onVerified = transport?.onEnvironmentVerified?.((environmentId) => syncNow(environmentId))
  if (onVerified) {
    unsubscribers.push(onVerified)
  }
  const onRemoved = transport?.onEnvironmentRemoved?.((environmentId) => {
    options.onRetryReset(environmentId)
  })
  if (onRemoved) {
    unsubscribers.push(onRemoved)
  }
  return {
    dispose: () => {
      if (debounceTimer) {
        clearTimeout(debounceTimer)
        debounceTimer = null
      }
      for (const unsubscribe of unsubscribers.splice(0)) {
        try {
          unsubscribe()
        } catch {
          // Listener cleanup is best effort during shutdown.
        }
      }
    }
  }
}
