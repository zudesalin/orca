import { describe, expect, it } from 'vitest'
import { GROK_ACP_DIALECT } from '../acp-dialects/grok-dialect'
import type { AcpDialectNotification } from '../acp-dialects/acp-dialect'
import { AcpTurnFailures } from './acp-turn-failures'
import type { AgentModelUnavailable } from '../../../shared/agent-session/options/model-catalog/agent-model-unavailable'

const MAGPIE_OFF =
  "provider 404: qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served; switch it on again in Magpie's Providers to use it"

function grokRetryFailure(message: string): AcpDialectNotification {
  const notification = GROK_ACP_DIALECT.notification?.(
    'session/update',
    {
      sessionId: 'chat-1',
      sessionUpdate: 'session/update',
      update: { sessionUpdate: 'retry_state', type: 'failed', message }
    },
    1
  )
  if (!notification) {
    throw new Error('Grok dialect did not map the retry failure')
  }
  return notification
}

function failureRow(failures: AcpTurnFailures, turn: string, notification: AcpDialectNotification) {
  const events = failures.notification(turn, notification)
  const event = events[0]
  if (event?.type !== 'item.update') {
    throw new Error('Expected a failure row')
  }
  const body = event.body as {
    kind: string
    text?: string
    failure?: { kind: string; detail?: { text: string; audience: string } }
  }
  return body
}

describe('AcpTurnFailures model availability', () => {
  it("maps Grok's switched-off provider refusal to modelUnavailable and reports it", () => {
    const seen: AgentModelUnavailable[] = []
    const failures = new AcpTurnFailures(
      'chat-1',
      GROK_ACP_DIALECT,
      'Grok',
      () => 'turn-1',
      (unavailable) => seen.push(unavailable)
    )

    const body = failureRow(failures, 'turn-1', grokRetryFailure(MAGPIE_OFF))

    expect(body.failure).toEqual({
      kind: 'modelUnavailable',
      detail: { text: MAGPIE_OFF, audience: 'person' }
    })
    expect(body.text).toContain(MAGPIE_OFF)
    expect(seen).toEqual([{ cause: 'providerOff', detail: MAGPIE_OFF }])
  })

  it('keeps the provider-off reason when the later refusal is only an opaque model id', () => {
    const seen: AgentModelUnavailable[] = []
    const failures = new AcpTurnFailures(
      'chat-1',
      GROK_ACP_DIALECT,
      'Grok',
      () => 'turn-2',
      (unavailable) => seen.push(unavailable)
    )
    failureRow(failures, 'turn-1', grokRetryFailure(MAGPIE_OFF))

    const body = failureRow(failures, 'turn-2', grokRetryFailure('unknown model id'))

    expect(body.failure).toEqual({
      kind: 'modelUnavailable',
      detail: { text: MAGPIE_OFF, audience: 'person' }
    })
    expect(body.text).not.toContain('unknown model id')
    expect(seen.at(-1)).toEqual({ cause: 'providerOff', detail: MAGPIE_OFF })
  })

  it('shows a lone opaque unknown model id as an unavailable model without misleading words', () => {
    const seen: AgentModelUnavailable[] = []
    const failures = new AcpTurnFailures(
      'chat-1',
      GROK_ACP_DIALECT,
      'Grok',
      () => 'turn-3',
      (unavailable) => seen.push(unavailable)
    )

    const body = failureRow(failures, 'turn-3', grokRetryFailure('unknown model id'))

    expect(body.failure).toEqual({ kind: 'modelUnavailable' })
    expect(body.text).toContain('the selected model')
    expect(body.text).not.toContain('unknown model id')
    expect(seen).toEqual([{ cause: 'modelNotFound' }])
  })

  it('leaves rate-limit and unrelated provider errors on the provider failure path', () => {
    const seen: AgentModelUnavailable[] = []
    const failures = new AcpTurnFailures(
      'chat-1',
      GROK_ACP_DIALECT,
      'Grok',
      () => 'turn-4',
      (unavailable) => seen.push(unavailable)
    )

    const body = failureRow(
      failures,
      'turn-4',
      grokRetryFailure('429 Too Many Requests: rate limit exceeded')
    )

    expect(body.failure).toBeUndefined()
    expect(body.text).toContain('rate limit')
    expect(seen).toEqual([])
  })
})
