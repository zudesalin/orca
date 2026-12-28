import type { AcpStructuredChild } from '../children/acp-structured-child'
import { acpProcessEnvironment } from '../../launch/acp-launch-invocation'
import type { AcpStructuredLaunch } from '../../launch/acp-structured-launch-resolution'
import type { AcpSessionSteering } from '../../acp-dialects/acp-steering-dialect'
import { askAcpContextReport } from '../../turns/acp-context-report'
import { acpNoModelSelected } from '../../turns/acp-model-command'
import type { AcpStructuredTurnsDeps } from '../../turns/acp-turn-dispatch-contract'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'

/** The spec's dialect, how its turns compact (a slash command, or the spec's own side channel) and
 *  what follows its last prompt. */
/** Ties the turn's model refusal and refusal callback to this chat's options and host. */
export function acpTurnsModelDeps(
  launch: AcpStructuredLaunch,
  options: AcpStructuredOptions,
  sessionId: string,
  deps: Pick<AcpStructuredSessionAdapterDeps, 'onModelUnavailable'>
): Pick<AcpStructuredTurnsDeps, 'modelRefusal' | 'onModelUnavailable'> {
  return {
    modelRefusal: (error) => acpNoModelSelected(launch.spec.dialect, options, error),
    onModelUnavailable: (unavailable) =>
      deps.onModelUnavailable?.(sessionId, options.currentModel(), unavailable)
  }
}

export function acpTurnsDialectDeps(
  launch: AcpStructuredLaunch,
  child: AcpStructuredChild,
  sessionId: string,
  steering: AcpSessionSteering | undefined,
  now: () => number
): Pick<
  AcpStructuredTurnsDeps,
  | 'dialect'
  | 'steering'
  | 'steeringUnconfirmed'
  | 'compactCommand'
  | 'compactSession'
  | 'onPromptsDone'
  | 'onQueueBoundary'
> {
  const { spec } = launch
  const compactSession = spec.compactSession
  return {
    dialect: spec.dialect,
    steering: steering && { sessionId, protocol: steering },
    steeringUnconfirmed: spec.dialect.sessionSteering && 'probe' in spec.dialect.sessionSteering,
    compactCommand: spec.dialect.compactCommand,
    onPromptsDone: () => {
      if (child.lane) {
        askAcpContextReport(child, child.lane, now)
      }
    },
    onQueueBoundary: () => {
      if (!child.ended && child.journalClosed === null) {
        child.events?.publish({ queueOnly: true })
      }
    },
    ...(compactSession
      ? {
          compactSession: (signal) =>
            compactSession({
              launch: {
                command: launch.command,
                prefixArgs: launch.prefixArgs,
                ...acpProcessEnvironment(launch)
              },
              cwd: child.cwd,
              sessionId,
              signal
            })
        }
      : {})
  }
}
