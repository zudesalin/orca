// Polls the WeCom drafts every 3 seconds while any caller is active; one timer that pauses hidden.
import { useEffect } from 'react'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { countWecomPendingMessages } from './wecom-conversations'
import { refreshWecomDrafts, useWecomDraftsStore } from './wecom-drafts-store'

const REFRESH_INTERVAL_MS = 3000

let activePollerCount = 0
let stopPolling: (() => void) | null = null

/** Refreshes every 3 seconds while any caller is active; pauses while the window is hidden. */
export function useWecomDraftsPolling(isActive: boolean): void {
  useEffect(() => {
    if (!isActive) {
      return
    }
    activePollerCount += 1
    if (activePollerCount === 1) {
      stopPolling = installWindowVisibilityInterval({
        run: () => void refreshWecomDrafts(),
        intervalMs: REFRESH_INTERVAL_MS,
        slowWhileUnfocused: true
      })
    }
    return () => {
      activePollerCount -= 1
      if (activePollerCount === 0 && stopPolling) {
        stopPolling()
        stopPolling = null
      }
    }
  }, [isActive])
}

/** The tab's badge: polls while the bot page's sidebar shows, whichever tab is open. */
export function useWecomPendingMessageCount(isActive: boolean): number {
  useWecomDraftsPolling(isActive)
  return useWecomDraftsStore((state) => (isActive ? countWecomPendingMessages(state.drafts) : 0))
}
