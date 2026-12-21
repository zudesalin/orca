import {
  hostAnsweredStatusProbe,
  hostStatusProbe,
  readPairingCandidateStatus
} from '../transport/connection/host-status-probe-operations'
import type { PairingCandidateClient } from './mobile-relay-physical-client'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'
import { PairedE2EEAuthenticationError } from '../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { AUTH_REJECTED } from '../transport/rpc/rpc-client-authentication-retry'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

/** The desktop refused the scanned code: it expired or a newer code replaced it. */
export class PairingCodeRejectedError extends Error {
  constructor() {
    super('desktop rejected the pairing code')
  }
}

// Relay and direct report a refused credential differently; old desktops use the same signals.
function isRefusedError(error: unknown): boolean {
  return (
    error instanceof PairedE2EEAuthenticationError ||
    (error instanceof Error && error.message === AUTH_REJECTED)
  )
}

function isRefusedReply(reply: RpcResponse): boolean {
  return !reply.ok && reply.error.code === 'unauthorized'
}

export type PairingCandidatePath = 'direct' | 'relay'
export type PairingDirectTier = 'lan' | 'tailscale'

export type PairingCandidate = {
  path: PairingCandidatePath
  client: PairingCandidateClient
  tier?: PairingDirectTier
  endpoint?: string
}

export type PairingCandidateWinner = PairingCandidate & {
  status: HostStatusReply | null
}

export class PairingStageTimeoutError extends Error {
  constructor(tier?: PairingDirectTier) {
    super(tier ? `${tier} pairing path timed out` : 'pairing path timed out')
  }
}

export function racePairingCandidates(
  candidates: readonly PairingCandidate[],
  options: { timeoutMs?: number; tier?: PairingDirectTier } = {}
): Promise<PairingCandidateWinner> {
  return new Promise((resolve, reject) => {
    const successes: PairingCandidateWinner[] = []
    let failures = 0
    let codeRejected = false
    let settled = false
    let selectionQueued = false
    let timer: ReturnType<typeof setTimeout> | null = null
    const closeAll = (except?: PairingCandidateClient): void => {
      for (const candidate of candidates) {
        if (candidate.client !== except) {
          candidate.client.close()
        }
      }
    }
    if (options.timeoutMs !== undefined) {
      timer = setTimeout(() => {
        if (settled) {
          return
        }
        settled = true
        closeAll()
        reject(new PairingStageTimeoutError(options.tier))
      }, options.timeoutMs)
    }
    for (const candidate of candidates) {
      void hostStatusProbe.request(candidate.client).then(
        (reply) => {
          if (settled) {
            candidate.client.close()
            return
          }
          if (!hostAnsweredStatusProbe(reply)) {
            failures++
            codeRejected ||= isRefusedReply(reply)
            candidate.client.close()
            rejectIfFinished()
            return
          }
          successes.push({ ...candidate, status: readPairingCandidateStatus(reply) })
          if (selectionQueued) {
            return
          }
          selectionQueued = true
          // Why: defer one microtask so simultaneous successes are visible and
          // direct deterministically wins the exact tie regardless of callback order.
          queueMicrotask(() => {
            if (settled) {
              return
            }
            settled = true
            if (timer) {
              clearTimeout(timer)
            }
            const winner = successes.find(({ path }) => path === 'direct') ?? successes[0]!
            closeAll(winner.client)
            resolve(winner)
          })
        },
        (error: unknown) => {
          if (settled) {
            return
          }
          failures++
          codeRejected ||= isRefusedError(error)
          rejectIfFinished()
        }
      )
    }

    function rejectIfFinished(): void {
      if (!settled && failures === candidates.length && successes.length === 0) {
        settled = true
        if (timer) {
          clearTimeout(timer)
        }
        closeAll()
        reject(
          codeRejected
            ? new PairingCodeRejectedError()
            : new Error('direct and relay pairing paths both failed')
        )
      }
    }
  })
}
