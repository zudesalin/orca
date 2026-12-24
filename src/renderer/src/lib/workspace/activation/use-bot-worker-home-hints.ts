import { useSyncExternalStore } from 'react'
import {
  getBotWorkerHomeHintsRevision,
  listBotWorkerHomeHints,
  subscribeBotWorkerHomeHints,
  type BotWorkerHomeHintEntry
} from './bot-worker-home-hints'

let cachedRevision = -1
let cachedHints: BotWorkerHomeHintEntry[] = []

function hintsSnapshot(): BotWorkerHomeHintEntry[] {
  const revision = getBotWorkerHomeHintsRevision()
  if (revision !== cachedRevision) {
    cachedRevision = revision
    cachedHints = listBotWorkerHomeHints()
  }
  return cachedHints
}

/** The active worker start Homes, re-rendering readers when a host reports a change. */
export function useBotWorkerHomeHints(): BotWorkerHomeHintEntry[] {
  return useSyncExternalStore(subscribeBotWorkerHomeHints, hintsSnapshot)
}
