import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'
import type { RpcClientReconnectSchedule } from './rpc-client-reconnect-schedule'
import type { RpcClientSocketCloseController } from './rpc-client-socket-close-controller'
import type { RpcClientSocketFactory } from './rpc-client-socket-factory'
import type { RpcClientSocketSession } from './rpc-client-socket-session'
import type { RpcSessionLivenessWatchdog } from './rpc-session-liveness-watchdog'
import {
  DECISIVE_PROBE_TIMEOUT_MS,
  LAN_RESUME_PROBE_TIMEOUT_MS
} from './rpc-session-liveness-probe'
import { isStaleForegroundDial } from './rpc-stale-dial'

const TAILNET_NETWORK_CHANGE_PROBE_LIMIT = 2

type DirectForegroundDependencies = {
  isIntentionallyClosed: () => boolean
  getState: () => ConnectionState
  reconnect: RpcClientReconnectSchedule
  socketClose: RpcClientSocketCloseController
  socketFactory: RpcClientSocketFactory
  liveness: RpcSessionLivenessWatchdog
  getLivenessSession: () => RpcClientSocketSession | null
  getSocketSession: () => RpcClientSocketSession | null
  isTailnetActive: () => boolean
}

export function createDirectForegroundNotifier(deps: DirectForegroundDependencies): {
  notify(reason?: ForegroundNudgeReason): void
} {
  function retryConnection(reason: ForegroundNudgeReason, followUp = false): void {
    if (deps.isIntentionallyClosed()) {
      return
    }
    const state = deps.getState()
    const dialing = deps.getSocketSession()
    const dialAgeMs = Date.now() - deps.socketFactory.getDialStartedAt()
    if (!deps.reconnect.canRetryFromHint(reason, dialAgeMs)) {
      if (reason === 'app-resume' && state === 'reconnecting') {
        deps.reconnect.restoreDormantBackoff()
      }
      return
    }
    if (reason !== 'focus' && dialing && isStaleForegroundDial(state, dialAgeMs, followUp)) {
      deps.socketClose.forceClose(dialing, { scheduleReconnect: false })
    }
    const currentState = deps.getState()
    if (reason === 'app-resume') {
      deps.reconnect.noteAppResume(currentState === 'reconnecting')
    }
    if (currentState === 'reconnecting') {
      deps.reconnect.redialNow(reason, followUp)
    }
  }

  function notify(reason: ForegroundNudgeReason = 'focus'): void {
    if (deps.isIntentionallyClosed()) {
      return
    }
    const state = deps.getState()
    if (state === 'connected') {
      const livenessSession = deps.getLivenessSession()
      if (livenessSession && reason === 'app-resume') {
        deps.reconnect.noteConnectedAppResume()
        const minimumMs = deps.isTailnetActive()
          ? DECISIVE_PROBE_TIMEOUT_MS
          : LAN_RESUME_PROBE_TIMEOUT_MS
        const timeoutMs = livenessSession.getResumeProbeTimeoutMs(minimumMs)
        deps.liveness.probeAfterBackground(
          livenessSession,
          timeoutMs,
          timeoutMs > minimumMs ? 2 : 1
        )
      } else if (livenessSession) {
        const networkChange = reason === 'network-change'
        deps.liveness.probeNow(
          livenessSession,
          networkChange ? DECISIVE_PROBE_TIMEOUT_MS : null,
          networkChange && deps.isTailnetActive() ? TAILNET_NETWORK_CHANGE_PROBE_LIMIT : 1
        )
      }
      return
    }
    if (reason === 'network-change') {
      deps.reconnect.retryAfterNetworkHint(
        (followUp) => retryConnection(reason, followUp),
        state === 'reconnecting'
      )
    } else {
      retryConnection(reason)
    }
  }

  return { notify }
}
