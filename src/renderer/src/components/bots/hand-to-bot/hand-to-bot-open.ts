// The workspace Hand to bot is open for, from its card's menu; the flow is mounted once, outside the card,
// so it outlives the card leaving Projects when the workspace moves under the bot.
import { useSyncExternalStore } from 'react'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { BotTakeOverWorker } from '../../../../../shared/bots/bot-take-over'

/** A worker being handed to a bot with its workspace: its row's title and what it reported. */
export type HandToBotWorker = Omit<BotTakeOverWorker, 'spec'>

/** The clicked row itself, since a workspace id can repeat across computers; `key` remounts the flow
 *  when the same workspace is handed again. */
export type HandToBotRequest = { worktree: Worktree; key: number; worker?: HandToBotWorker }

let request: HandToBotRequest | null = null
let opened = 0
const listeners = new Set<() => void>()

function publish(next: HandToBotRequest | null): void {
  request = next
  for (const listener of listeners) {
    listener()
  }
}

export function openHandToBot(worktree: Worktree): void {
  opened += 1
  publish({ worktree, key: opened })
}

/** Opens the same picker for a worker: its workspace moves with it and the target bot picks it up. */
export function openWorkerHandToBot(worktree: Worktree, worker: HandToBotWorker): void {
  opened += 1
  publish({ worktree, key: opened, worker })
}

export function closeHandToBot(): void {
  publish(null)
}

export function useHandToBotRequest(): HandToBotRequest | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => request
  )
}
