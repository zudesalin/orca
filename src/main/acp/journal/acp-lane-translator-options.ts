import type { AcpStructuredLaneDeps } from './acp-structured-lane'
import type { AcpTimelineTranslatorOptions } from '../timeline/acp-timeline-translator'

export function acpLaneTranslatorOptions(
  deps: AcpStructuredLaneDeps,
  onTextDropped: AcpTimelineTranslatorOptions['onTextDropped']
): AcpTimelineTranslatorOptions {
  return {
    sessionId: deps.providerSessionId,
    dialect: deps.dialect,
    agentName: deps.agentName,
    onTextDropped,
    numbersMessages: deps.requestGeneration !== undefined,
    ...(deps.probeLocalPid ? { probeLocalPid: deps.probeLocalPid } : {}),
    ...(deps.onModelUnavailable ? { onModelUnavailable: deps.onModelUnavailable } : {}),
    ...(deps.workingContextWindow ? { workingContextWindow: deps.workingContextWindow } : {})
  }
}
