import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock } from '../generated/acp-protocol.generated'
import type { AcpSessionSteering } from './acp-steering-dialect'

const interjectReplySchema = lazyZodSchema(() =>
  z.object({ result: z.object({ status: z.literal('queued') }) })
)

function interjectText(prompt: readonly ContentBlock[]): string | undefined {
  if (prompt.some((block) => block.type !== 'text')) {
    return undefined
  }
  const text = prompt.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n\n')
  return text.trim() ? text : undefined
}

/** Grok's `_x.ai/interject` appends the text as a synthetic user message to the running turn. */
export const grokSessionSteering: AcpSessionSteering = {
  supported: () => true,
  steer: async (connection, sessionId, { prompt }) => {
    const text = interjectText(prompt)
    if (text === undefined) {
      return 'failed'
    }
    const reply = interjectReplySchema.safeParse(
      await connection.requestExtension('_x.ai/interject', { sessionId, text })
    )
    return reply.success ? 'injected' : undefined
  }
}
