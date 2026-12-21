import type { ConnectOptions } from '../transport/rpc/direct-rpc-connect'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { MobileRelayPairingJournal } from './mobile-relay-pairing-journal'
import type { connectMobileRelayForPairing } from './mobile-relay-physical-client'
import type { PairingCandidateClient } from './mobile-relay-physical-client'
import type { resolvePairingInviteThroughDirector } from './mobile-relay-invite-director'
import type { updateMobileRelayPairingJournal } from './mobile-relay-pairing-journal-store'
import { attributePairingLogPath } from '../diagnostics/connection/pairing-log-path'
import { createRecoveringPairingRelayCandidate } from './pairing-relay-candidate'
import type { PairingRelayLogger } from '../diagnostics/connection/pairing-relay-log'
import { redactSocketEndpoint } from '../diagnostics/connection/socket-event-debug'
import { PAIRING_DIRECT_TIER_TIMEOUT_MS, type DirectPairingStage } from './pairing-direct-candidate'
import {
  PairingCodeRejectedError,
  racePairingCandidates,
  type PairingCandidate,
  type PairingCandidateWinner
} from './pairing-candidate-race'

// Relay is the last fallback after LAN (3s) and Tailscale (5s); leave it most of the pairing window.
const PAIRING_RELAY_STAGE_TIMEOUT_MS = 20_000

export type PairingStagePlan = {
  stages: DirectPairingStage[]
  lastResort: (() => PairingCandidate) | null
}

export async function racePairingPaths(args: {
  offer: PairingOffer
  plan: PairingStagePlan
  initialJournal: MobileRelayPairingJournal | null
  setJournal: (journal: MobileRelayPairingJournal) => void
  connectOptions: ConnectOptions | undefined
  connectRelay: typeof connectMobileRelayForPairing
  resolveInviteDirector: typeof resolvePairingInviteThroughDirector
  updateJournal: typeof updateMobileRelayPairingJournal
  now: () => number
  clients: Set<PairingCandidateClient>
  log: PairingRelayLogger
  assertActive: () => void
}): Promise<PairingCandidateWinner> {
  let journal = args.initialJournal
  let winner: PairingCandidateWinner | null = null
  let lastError: unknown = null
  for (const stage of args.plan.stages) {
    args.assertActive()
    args.log(
      'info',
      `Pairing: trying ${stage.tier} path`,
      stage.endpoints.map(redactSocketEndpoint).join(', ')
    )
    try {
      winner = await racePairingCandidates(stage.dial(), {
        timeoutMs: stage.timeoutMs,
        tier: stage.tier
      })
      args.log(
        'success',
        `Pairing: ${stage.tier} path answered`,
        `${redactSocketEndpoint(winner.endpoint ?? '')} (${stage.timeoutMs}ms budget)`
      )
      break
    } catch (error) {
      if (error instanceof PairingCodeRejectedError) {
        throw error
      }
      lastError = error
      args.log(
        'warn',
        `Pairing: ${stage.tier} path unavailable`,
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  if (!winner && journal) {
    args.log(
      'info',
      'Relay: pairing candidate started',
      redactSocketEndpoint(journal.metadata.relay.cellUrl)
    )
    const relayClient = createRecoveringPairingRelayCandidate({
      journal,
      connect: (relay, onLog) =>
        args.connectRelay({
          relay,
          deviceToken: args.offer.deviceToken,
          desktopPublicKeyB64: args.offer.publicKeyB64,
          onLog
        }),
      resolveDirector: (relay) => args.resolveInviteDirector({ relay }),
      persistMove: async (relay) => {
        journal = {
          ...journal!,
          metadata: {
            ...journal!.metadata,
            relay: {
              ...journal!.metadata.relay,
              cellUrl: relay.cellUrl,
              assignmentEpoch: relay.assignmentEpoch
            }
          }
        }
        args.setJournal(journal)
        await args.updateJournal(journal.metadata.journalId, () => journal!.metadata)
      },
      now: args.now,
      onLog: attributePairingLogPath('relay', args.connectOptions?.onLog)
    })
    args.clients.add(relayClient)
    const relayCandidate: PairingCandidate = { path: 'relay', client: relayClient }
    try {
      winner = await racePairingCandidates([relayCandidate], {
        timeoutMs: PAIRING_RELAY_STAGE_TIMEOUT_MS
      })
      args.log('success', 'Pairing: relay path answered', `winner: ${winner.path}`)
    } catch (error) {
      if (error instanceof PairingCodeRejectedError) {
        throw error
      }
      lastError = error
      args.log(
        'warn',
        'Pairing: relay path unavailable',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  if (!winner && args.plan.lastResort) {
    args.assertActive()
    try {
      winner = await racePairingCandidates([args.plan.lastResort()], {
        timeoutMs: PAIRING_DIRECT_TIER_TIMEOUT_MS.lan
      })
    } catch (error) {
      if (error instanceof PairingCodeRejectedError) {
        throw error
      }
      lastError = error
    }
  }
  if (!winner) {
    throw lastError ?? new Error('direct and relay pairing paths both failed')
  }
  return winner
}
