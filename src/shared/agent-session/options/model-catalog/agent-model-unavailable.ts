import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'

/** Why a model can be listed yet cannot serve a send. */
export type AgentModelUnavailableCause = 'providerOff' | 'modelNotFound'

/** A provider's own refusal that a listed model is not currently usable. */
export type AgentModelUnavailable = {
  cause: AgentModelUnavailableCause
  /** The provider's words that proved it, absent when they name only an opaque id. */
  detail?: string
}

const UNAVAILABLE_DETAIL_LIMIT = 400

// Auth, quota and rate limits are account or capacity states, never proof a model is gone.
const ACCOUNT_OR_CAPACITY =
  /rate.?limit|quota|usage limit|too many requests|\b429\b|\b401\b|\b403\b|unauthori[sz]ed|authenticat|sign.?in|log.?in|api.?key|billing|credit/i

// A provider that is off names the thing to turn on; match it before generic not-found wording.
const PROVIDER_OFF =
  /switched\s+off|switch\s+it\s+(?:back\s+)?on|is\s+not\s+served|isn't\s+served|provider\b[^.;]{0,80}\b(?:disabled|turned\s+off|switched\s+off|is\s+off|paused|not\s+(?:enabled|served|running))\b|(?:disabled|turned\s+off|switched\s+off)\s+(?:in|on|for)\s+(?:the\s+)?provider/i

const MODEL_NOT_FOUND =
  /unknown\s+model|invalid\s+model|model\b[^.;]{0,60}\b(?:not\s+found|not\s+exist|doesn't\s+exist|does\s+not\s+exist|could\s+not\s+be\s+found)|no\s+such\s+model|model_not_found/i

const OPAQUE_MODEL_NOT_FOUND = /^(?:unknown|invalid) model(?: id)?\.?$/i

function trimmed(text: string | undefined): string {
  return text?.trim() ?? ''
}

/** Read a provider's refusal text as a model-availability fact; unrelated errors return undefined. */
export function classifyAgentModelUnavailable(
  text: string | undefined
): AgentModelUnavailable | undefined {
  const words = trimmed(text)
  if (!words || ACCOUNT_OR_CAPACITY.test(words)) {
    return undefined
  }
  const detail = sliceAtCodeUnitLimit(words, UNAVAILABLE_DETAIL_LIMIT).trim()
  if (PROVIDER_OFF.test(words)) {
    return detail ? { cause: 'providerOff', detail } : { cause: 'providerOff' }
  }
  if (MODEL_NOT_FOUND.test(words)) {
    // "unknown model id" names nothing actionable; show the selected model instead.
    return OPAQUE_MODEL_NOT_FOUND.test(detail)
      ? { cause: 'modelNotFound' }
      : { cause: 'modelNotFound', detail }
  }
  return undefined
}
