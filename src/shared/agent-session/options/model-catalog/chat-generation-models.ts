// Narrows a picker's model rows to models a text-generation agent can answer with.
export type ChatGenerationModelRow = {
  id: string
  label: string
  description?: string
}

const NON_CHAT_MODEL_TOKENS = [
  'audio',
  'computer-use',
  'dall-e',
  'dalle',
  'embed',
  'embedding',
  'embeddings',
  'flux',
  'image',
  'images',
  'imagegen',
  'moderation',
  'realtime',
  'rerank',
  'search',
  'sora',
  'speech',
  'transcribe',
  'transcription',
  'tts',
  'veo',
  'video',
  'videogen',
  'whisper'
]

const NON_CHAT_MODEL_PATTERN = new RegExp(
  `(?:^|[/_.:\\s-])(?:${NON_CHAT_MODEL_TOKENS.join('|')})(?=$|[/_.:\\s-])`,
  'i'
)

export function isChatGenerationModel(
  model: Pick<ChatGenerationModelRow, 'id' | 'label'>
): boolean {
  const id = model.id.trim()
  if (!id) {
    return false
  }
  return !NON_CHAT_MODEL_PATTERN.test(id) && !NON_CHAT_MODEL_PATTERN.test(model.label)
}

/** The model's own name without an agent's provider or gateway prefix (`magpie/newapi/x` -> `x`). */
export function chatGenerationModelKey(modelId: string): string {
  const normalized = modelId.trim().toLowerCase()
  const slash = normalized.lastIndexOf('/')
  return slash === -1 ? normalized : normalized.slice(slash + 1)
}

/** Non-chat rows and repeated rows for the same model from another provider drop out. */
export function uniqueChatGenerationModels<T extends ChatGenerationModelRow>(
  models: readonly T[]
): T[] {
  const seen = new Set<string>()
  const kept: T[] = []
  for (const model of models) {
    if (!isChatGenerationModel(model)) {
      continue
    }
    const id = model.id.trim()
    const key = chatGenerationModelKey(id)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    kept.push({ ...model, id, label: model.label.trim() || id })
  }
  return kept
}
