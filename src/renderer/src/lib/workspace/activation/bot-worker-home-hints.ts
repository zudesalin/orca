import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type BotWorkerHomeHint = { homeKey: string; homeHostId: ExecutionHostId }

// Active workers started from a bot chat, as the worker host's dispatches report them; lets opens on
// existing (unstamped) worktrees land in the starter's Home tab.
const hintsByHost = new Map<string, Map<string, string>>()

function hostKey(hostId: ExecutionHostId): string {
  return hostId
}

/** Replaces one host's active worker homes; an empty map forgets every worker there. */
export function setBotWorkerHomeHints(
  hostId: ExecutionHostId,
  homes: Readonly<Record<string, string>>
): void {
  const entries = Object.entries(homes).filter(
    ([workspaceKey, homeKey]) => workspaceKey.length > 0 && homeKey.length > 0
  )
  hintsByHost.set(hostKey(hostId), new Map(entries))
}

export function findBotWorkerHomeHint(
  workspaceKey: string,
  hostId?: ExecutionHostId
): BotWorkerHomeHint | undefined {
  if (hostId) {
    const homeKey = hintsByHost.get(hostKey(hostId))?.get(workspaceKey)
    if (homeKey) {
      return { homeKey, homeHostId: hostId }
    }
  }
  for (const [candidateHost, homes] of hintsByHost) {
    const homeKey = homes.get(workspaceKey)
    if (homeKey) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys are ExecutionHostId values stored above.
      return { homeKey, homeHostId: candidateHost as ExecutionHostId }
    }
  }
  return undefined
}

export function _resetBotWorkerHomeHintsForTests(): void {
  hintsByHost.clear()
}
