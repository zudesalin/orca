import type { AgentLaunchPreferences } from '../../../../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import type { StructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'

const nonEmptyOption = (value: string | null | undefined): string | undefined =>
  value?.trim() || undefined

function launchSelection(options: Readonly<Record<string, string>> | undefined): string {
  const model = nonEmptyOption(options?.model)
  const effort = nonEmptyOption(options?.effort)
  const parts = [
    model ? `model ${model}` : undefined,
    effort ? `effort ${effort}` : undefined
  ].filter((part): part is string => Boolean(part))
  return parts.length ? parts.join(' / ') : 'its default model'
}

function launchOptionsMatch(
  options: Readonly<Record<string, string>> | undefined,
  wanted: Readonly<Record<string, string>>
): boolean {
  if (wanted.model !== undefined && options?.model !== wanted.model) {
    return false
  }
  return (options?.effort ?? undefined) === wanted.effort
}

function launchOptionsEqual(
  left: Readonly<Record<string, string>> | undefined,
  right: Readonly<Record<string, string>> | undefined
): boolean {
  const keys = Object.keys(left ?? {})
  return (
    keys.length === Object.keys(right ?? {}).length &&
    keys.every((key) => left?.[key] === right?.[key])
  )
}

/** Applies the initiating chat's model and effort to a reopened worker chat, reporting when the chat kept its own. */
export async function applyReopenedChatLaunchPreferences(args: {
  host: StructuredAgentSessionHost | null
  sessionId: string | undefined
  agent: string | undefined
  preferences: AgentLaunchPreferences | undefined
  savedOptions: Readonly<Record<string, string>> | undefined
}): Promise<{ options: Readonly<Record<string, string>> | undefined; warning?: string }> {
  const { host, sessionId, agent, preferences, savedOptions } = args
  const wanted: Record<string, string> = {}
  const model = nonEmptyOption(preferences?.model)
  const effort = nonEmptyOption(preferences?.effort)
  if (model) {
    wanted.model = model
  }
  if (effort) {
    wanted.effort = effort
  }
  if (Object.keys(wanted).length === 0 || launchOptionsMatch(savedOptions, wanted)) {
    return { options: savedOptions }
  }
  const fallback = (
    reason: string,
    kept: Readonly<Record<string, string>> | undefined = savedOptions,
    error?: unknown
  ) => {
    console.warn('[orchestration] worker follow-up kept its reopened chat settings', {
      sessionId,
      requested: wanted,
      kept,
      reason,
      ...(error === undefined ? {} : { error })
    })
    return {
      options: kept,
      warning: `not applying ${launchSelection(wanted)} to the worker's reopened chat: ${reason}; it kept ${launchSelection(kept)}.`
    }
  }
  if (!host || !sessionId) {
    return fallback('Orca cannot reach the worker chat session')
  }
  let record: ReturnType<StructuredAgentSessionHost['deps']['store']['getRecord']>
  try {
    record = host.deps.store.getRecord(sessionId)
  } catch (error) {
    return fallback('its chat record is unreadable', savedOptions, error)
  }
  if (!record) {
    return fallback('its chat record is unavailable')
  }
  if (agent && record.provider !== agent) {
    return fallback(`its chat runs ${record.provider} instead of ${agent}`)
  }
  try {
    await host.mutations.applyLaunchOptionsBatch([sessionId], {
      provider: record.provider,
      options: wanted
    })
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return fallback(`applying the options failed (${detail})`, savedOptions, error)
  }
  let applied: Readonly<Record<string, string>> | undefined
  try {
    applied = host.deps.store.getRecord(sessionId)?.options
  } catch (error) {
    return fallback('its saved chat options could not be read back', savedOptions, error)
  }
  if (!launchOptionsMatch(applied, wanted)) {
    return fallback(
      launchOptionsEqual(applied, savedOptions)
        ? 'the saved chat options did not change'
        : `the saved chat options settled on ${launchSelection(applied)}`,
      applied
    )
  }
  return { options: applied }
}
