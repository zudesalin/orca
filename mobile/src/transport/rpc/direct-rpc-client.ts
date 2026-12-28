import type { ConnectOptions } from './direct-rpc-connect'
import type { RpcClient } from './rpc-client-contract'
import type { MobileConnectionPath } from '../connection/stable-logical-rpc-client'
import { DirectConnectionLog } from '../../diagnostics/connection/direct-connection-log'
import { redactSocketEndpoint } from '../../diagnostics/connection/socket-event-debug'
import { DirectEndpointRotation } from './direct-endpoint-rotation'
import { createDirectLivenessWatchdog } from './direct-rpc-liveness'
import { createDirectForegroundNotifier } from './direct-rpc-foreground'
import { AUTH_REJECTED, RpcClientAuthenticationRetry } from './rpc-client-authentication-retry'
import { RpcClientConnectionState } from './rpc-client-connection-state'
import {
  RpcClientReconnectSchedule,
  RPC_RECONNECT_ATTEMPT_LIMIT
} from './rpc-client-reconnect-schedule'
import { buildDirectRpcWireRequest, type RpcRequestFrame } from './rpc-envelope-fields'
import { RpcClientRequestTracker } from './rpc-client-request-tracker'
import { RpcClientSocketCloseController } from './rpc-client-socket-close-controller'
import { RpcClientSocketFactory } from './rpc-client-socket-factory'
import type { RpcClientSocketSession } from './rpc-client-socket-session'
import { RpcClientStreamRegistry } from './rpc-client-stream-registry'
import { livenessProbeFrame, LIVENESS_REQUEST_ID_PREFIX } from './rpc-session-liveness-probe'
import { RpcSessionLivenessWatchdog } from './rpc-session-liveness-watchdog'
import type { ConnectionState, ForegroundNudgeReason } from '../connection/connection-state'
import type { RpcResponse } from './rpc-wire-types'
import { negotiateMobileRuntimeCapabilities } from '../connection/mobile-runtime-capability-negotiation'

export class DirectRpcClient implements RpcClient {
  private readonly endpointRotation: DirectEndpointRotation
  private readonly foreground: ReturnType<typeof createDirectForegroundNotifier>
  private socketSession: RpcClientSocketSession | null = null
  private readonly connectionState: RpcClientConnectionState
  private readonly reconnect: RpcClientReconnectSchedule
  private readonly requests: RpcClientRequestTracker
  private readonly streams: RpcClientStreamRegistry
  private readonly liveness: RpcSessionLivenessWatchdog
  private readonly socketFactory: RpcClientSocketFactory
  private readonly authenticationRetry: RpcClientAuthenticationRetry
  private readonly socketClose: RpcClientSocketCloseController
  private requestCounter = 0
  private readonly connectionLog: DirectConnectionLog
  private intentionallyClosed = false
  private authenticationGeneration = 0
  private livenessSession: RpcClientSocketSession | null = null

  constructor(
    endpoint: string,
    private readonly deviceToken: string,
    serverPublicKeyB64: string,
    private readonly options: ConnectOptions
  ) {
    this.endpointRotation = new DirectEndpointRotation(endpoint, options.directEndpoints)
    this.connectionLog = new DirectConnectionLog(() => this.endpointRotation.active, options.onLog)
    this.reconnect = new RpcClientReconnectSchedule({
      tailnetEndpoint: this.endpointRotation.allTailnet,
      previouslyConnected: options.previouslyConnected,
      openConnection: () => this.openConnection(true),
      rejectConnectWaiters: (reason) => this.connectionState.rejectWaiters(reason),
      emitLog: (message, detail) =>
        this.connectionLog.emit('info', message, detail, { code: 'retry-scheduled' })
    })
    this.connectionState = new RpcClientConnectionState({
      getEndpoint: () => this.endpointRotation.active,
      initialListener: options.onStateChange,
      getReconnectAttempt: () => this.reconnect.getAttempt(),
      isClosed: () => this.intentionallyClosed
    })
    this.streams = new RpcClientStreamRegistry({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      sendFrame: (frame) => {
        // A synchronous close has already marked the streams for replay.
        const session = this.socketSession
        return this.sendFrame(frame) && this.socketSession === session
      }
    })
    this.requests = new RpcClientRequestTracker({
      nextId: () => this.nextId(),
      getState: () => this.connectionState.get(),
      waitForConnected: (timeoutMs) => this.waitForConnected(timeoutMs),
      sendFrame: (frame) => this.sendFrame(frame)
    })
    this.liveness = createDirectLivenessWatchdog({
      isTailnetActive: () => this.endpointRotation.isTailnetActive(),
      getLivenessSession: () => this.livenessSession,
      getSocketSession: () => this.socketSession,
      socketClose: () => this.socketClose,
      sendProbe: (id) => this.sendLivenessProbe(id),
      onTimeout: this.connectionLog.livenessTimeout
    })
    this.socketFactory = new RpcClientSocketFactory({
      getEndpoint: () => this.endpointRotation.active,
      deviceToken,
      serverPublicKeyB64,
      prepareDeviceKeyAuth: options.prepareDeviceKeyAuth,
      getCurrentSocket: () => this.socketSession?.socket ?? null,
      getState: () => this.getState(),
      getReconnectAttempt: () => this.getReconnectAttempt(),
      getLastConnectedAt: () => this.getLastConnectedAt(),
      isIntentionallyClosed: () => this.intentionallyClosed,
      emitLog: this.connectionLog.emit,
      onHandshakeStarted: () => this.connectionState.publish('handshaking'),
      onAuthenticated: (session) => this.handleAuthenticated(session),
      onAuthRejected: (reason) => this.authenticationRetry.reject(reason),
      onRpcResponse: (session, response) => this.handleRpcResponse(session, response),
      onBinary: (bytes) => this.streams.handleBinary(bytes),
      onAuthenticatedInbound: (session) => this.liveness.noteAuthenticatedInbound(session),
      onClosed: (session, closeCode) => this.socketClose.handle(session, closeCode),
      onForcedClose: (session) => this.socketClose.forceClose(session)
    })
    this.authenticationRetry = new RpcClientAuthenticationRetry({
      getEndpoint: () => this.endpointRotation.active,
      stopLiveness: () => this.stopLiveness(),
      emitWarning: (message, detail) =>
        this.connectionLog.emit('warn', message, detail, { code: 'authentication-rejected' }),
      retry: (reason) => this.retryAuthentication(reason),
      latchFailure: (reason) => this.latchAuthenticationFailure(reason)
    })
    this.socketClose = new RpcClientSocketCloseController({
      connectionState: this.connectionState,
      reconnect: this.reconnect,
      requests: this.requests,
      streams: this.streams,
      socketFactory: this.socketFactory,
      authenticationRetry: this.authenticationRetry,
      getCurrentSession: () => this.socketSession,
      clearCurrentSession: () => (this.socketSession = null),
      getAuthenticationGeneration: () => this.authenticationGeneration,
      isIntentionallyClosed: () => this.intentionallyClosed,
      tryNextDirectEndpoint: (session) => this.rotateToNextEndpoint(session),
      stopLiveness: (session) => this.stopLiveness(session),
      emitWarning: (message, detail, evidence) =>
        this.connectionLog.emit('warn', message, detail, evidence)
    })
    this.foreground = createDirectForegroundNotifier({
      isIntentionallyClosed: () => this.intentionallyClosed,
      getState: () => this.getState(),
      reconnect: this.reconnect,
      socketClose: this.socketClose,
      socketFactory: this.socketFactory,
      liveness: this.liveness,
      getLivenessSession: () => this.livenessSession,
      getSocketSession: () => this.socketSession,
      isTailnetActive: () => this.endpointRotation.isTailnetActive()
    })
    this.openConnection()
  }

  sendRequest: RpcClient['sendRequest'] = (...args) => this.requests.sendRequest(...args)

  subscribe: RpcClient['subscribe'] = (...args) => this.streams.subscribe(...args)

  updateTerminalSubscriptionViewport: RpcClient['updateTerminalSubscriptionViewport'] = (...args) =>
    this.streams.updateTerminalViewport(...args)

  getState = (): ConnectionState => this.connectionState.get()

  getActiveEndpoint = (): string | null => this.endpointRotation.active

  getActivePath = (): MobileConnectionPath => this.endpointRotation.path

  getReconnectAttempt = (): number => this.reconnect.getAttempt()

  getLastConnectedAt = (): number | null => this.connectionState.getLastConnectedAt()

  getLastInboundAt = (): number | null => this.liveness.getLastInboundAt() || null

  getTranscriptHashB64 = (): string | null => this.socketSession?.getTranscriptHashB64() ?? null

  isDeviceKeyAuthenticated = (): boolean => this.socketSession?.isDeviceKeyAuthenticated() ?? false

  getAuthenticatedDeviceKeyId = (): string | null =>
    this.socketSession?.getAuthenticatedDeviceKeyId() ?? null

  onStateChange = (listener: (state: ConnectionState) => void): (() => void) =>
    this.connectionState.addListener(listener)

  // The watchdog starts before capability negotiation, when a probe cannot be written yet.
  readonly probeLivenessNow = (): void =>
    void (this.getState() === 'connected' && this.liveness.probeCurrentDecisively())

  notifyForeground(reason: ForegroundNudgeReason = 'focus'): void {
    this.foreground.notify(reason)
  }

  close(): void {
    this.intentionallyClosed = true
    this.reconnect.cancel()
    const session = this.socketSession
    session?.clearTimers()
    this.stopLiveness()
    session?.close()
    this.socketSession = null
    session?.clearKey()
    this.connectionState.publish('disconnected')
    this.requests.rejectAll('Client closed', { deliveryUnknown: true })
  }

  private openConnection(resetPreferred = false): void {
    if (this.intentionallyClosed) {
      return
    }
    this.endpointRotation.selectEndpoint(resetPreferred)
    this.connectionState.publish('connecting')
    this.socketSession = this.socketFactory.open()
  }

  // A socket that never authenticated on this address may simply be unreachable here; try the next.
  private rotateToNextEndpoint(session: RpcClientSocketSession): boolean {
    if (this.intentionallyClosed || session.wasAuthenticated()) {
      return false
    }
    const next = this.endpointRotation.advanceForRetry()
    if (!next) {
      return false
    }
    this.connectionLog.emit('info', 'Trying next direct address', redactSocketEndpoint(next), {
      code: 'direct-endpoint-fallback'
    })
    this.openConnection()
    return true
  }

  private handleAuthenticated(session: RpcClientSocketSession): void {
    this.livenessSession = session
    this.liveness.start(session)
    const generation = ++this.authenticationGeneration
    negotiateMobileRuntimeCapabilities({
      sendRequest: (m, p) => this.requests.sendAuthenticatedRequest(m, p, 5_000),
      hostId: this.options.hostId,
      showPass: this.options.showPass,
      current: () => this.socketSession === session && this.authenticationGeneration === generation,
      onReady: () => {
        this.endpointRotation.promoteActive()
        this.options.onEndpointConnected?.(this.endpointRotation.active)
        this.reconnect.authenticated()
        this.authenticationRetry.accepted()
        this.connectionState.publish('connected')
        this.connectionLog.connected()
        this.streams.replayAfterAuthentication()
      },
      onFailure: () => this.socketClose.forceClose(session)
    })
  }

  private handleRpcResponse(session: RpcClientSocketSession, response: RpcResponse): void {
    if (response.id.startsWith(LIVENESS_REQUEST_ID_PREFIX)) {
      this.reconnect.clearConnectedAppResume()
      this.liveness.noteProbeReply(session, response.id)
      return
    }
    if (!response.ok && response.error.code === 'unauthorized') {
      // Settle this correlated refusal before marking other written requests unknown.
      this.requests.resolve(response)
      return this.authenticationRetry.reject(AUTH_REJECTED)
    }
    if (!this.streams.handleResponse(response)) {
      this.requests.resolve(response)
    }
  }

  private stopLiveness(session?: RpcClientSocketSession): void {
    if (this.livenessSession && (!session || this.livenessSession === session)) {
      this.liveness.stop(this.livenessSession)
      this.livenessSession = null
    }
  }

  private retryAuthentication(reason: string): void {
    const closing = this.socketSession
    this.socketSession = null
    closing?.clearKey()
    this.streams.markForReplay()
    this.requests.rejectAll(reason, { deliveryUnknown: true })
    closing?.close()
    this.connectionState.publish('reconnecting')
    this.reconnect.schedule()
  }

  private latchAuthenticationFailure(reason: string): void {
    this.intentionallyClosed = true
    this.reconnect.cancel()
    this.socketSession?.close()
    this.socketSession = null
    this.connectionState.publish('auth-failed')
    this.requests.rejectAll(reason, { deliveryUnknown: true })
  }

  // The one place a direct request gains its credential and its caller's envelope.
  private sendFrame(frame: RpcRequestFrame): boolean {
    const wireToken = this.socketSession?.isDeviceKeyAuthenticated() ? undefined : this.deviceToken
    return this.socketSession?.sendEncrypted(buildDirectRpcWireRequest(frame, wireToken)) ?? false
  }

  private sendLivenessProbe(id: string): boolean {
    return this.getState() === 'connected' && this.sendFrame(livenessProbeFrame(id))
  }

  private waitForConnected(timeoutMs?: number): Promise<void> {
    return this.getState() === 'reconnecting' &&
      this.getReconnectAttempt() >= RPC_RECONNECT_ATTEMPT_LIMIT
      ? Promise.reject(new Error('Connection retry limit reached'))
      : this.connectionState.waitForConnected(timeoutMs)
  }

  private nextId = (): string => `rpc-${++this.requestCounter}-${Date.now()}`
}
