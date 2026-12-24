import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type BotWorkerHomeHint = { homeKey: string; homeHostId: ExecutionHostId }

export type BotWorkerHomeHintEntry = BotWorkerHomeHint & { workspaceKey: string }

// Active workers started from a bot chat, as the worker host's dispatches report them; lets opens on
// existing (unstamped) worktrees land in the starter's Home tab.
const hintsByHost = new Map<ExecutionHostId, Map<string, string>>()
const listeners = new Set<() => void>()
let revision = 0

function notify(): void {
  revision += 1
  for (const listener of listeners) {
    listener()
  }
}

/** Replaces one host's active worker homes; an empty map forgets every worker there. */
export function setBotWorkerHomeHints(
  hostId: ExecutionHostId,
  homes: Readonly<Record<string, string>>
): void {
  const entries = Object.entries(homes).filter(
    ([workspaceKey, homeKey]) => workspaceKey.length > 0 && homeKey.length > 0
  )
  const previous = hintsByHost.get(hostId)
  const next = new Map(entries)
  if (
    previous &&
    previous.size === next.size &&
    [...next].every(([workspaceKey, homeKey]) => previous.get(workspaceKey) === homeKey)
  ) {
    return
  }
  hintsByHost.set(hostId, next)
  notify()
}

export function subscribeBotWorkerHomeHints(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getBotWorkerHomeHintsRevision(): number {
  return revision
}

/** Every active worker's start Home, across hosts. */
export function listBotWorkerHomeHints(): BotWorkerHomeHintEntry[] {
  const hints: BotWorkerHomeHintEntry[] = []
  for (const [homeHostId, homes] of hintsByHost) {
    for (const [workspaceKey, homeKey] of homes) {
      hints.push({ workspaceKey, homeKey, homeHostId })
    }
  }
  return hints
}

export function findBotWorkerHomeHint(
  workspaceKey: string,
  hostId?: ExecutionHostId
): BotWorkerHomeHint | undefined {
  if (hostId) {
    const homeKey = hintsByHost.get(hostId)?.get(workspaceKey)
    if (homeKey) {
      return { homeKey, homeHostId: hostId }
    }
  }
  for (const [homeHostId, homes] of hintsByHost) {
    const homeKey = homes.get(workspaceKey)
    if (homeKey) {
      return { homeKey, homeHostId }
    }
  }
  return undefined
}

export function _resetBotWorkerHomeHintsForTests(): void {
  if (hintsByHost.size === 0) {
    return
  }
  hintsByHost.clear()
  notify()
}
