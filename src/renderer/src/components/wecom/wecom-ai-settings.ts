// Persisted reply presets and model choice for the WeCom tab's AI suggestions.
import type {
  WecomDraftAiAgentOption,
  WecomDraftAiCatalog,
  WecomDraftAiModelOption
} from '../../../../shared/wecom/wecom-drafts-contract'

export type WecomReplyPreset = { id: string; name: string; instruction: string }
export type WecomAiModelRef = { agentId: string; modelId: string }

const PRESETS_STORAGE_KEY = 'orca.wecom.aiPresets.v1'
const PRESET_ID_STORAGE_KEY = 'orca.wecom.aiPresetId.v1'
const MODEL_STORAGE_KEY = 'orca.wecom.aiModel.v1'

export const DEFAULT_WECOM_REPLY_PRESETS: readonly WecomReplyPreset[] = [
  {
    id: 'default',
    name: '默认回复',
    instruction: '根据收到的消息，写一条自然、得体的中文微信回复，简洁明了。'
  },
  {
    id: 'brief',
    name: '简短口语',
    instruction: '用简短、口语化的方式回复，像平时微信聊天一样，一两句话即可，不要啰嗦。'
  },
  {
    id: 'polite',
    name: '礼貌正式',
    instruction: '使用礼貌、正式、周全的语气回复，适合工作或对外沟通，条理清楚。'
  },
  {
    id: 'warm',
    name: '热情友好',
    instruction: '用热情、友好、带一点温度的语气回复，可以适当使用表情符号，让人感觉亲切。'
  }
]

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function defaultWecomReplyPresets(): WecomReplyPreset[] {
  return DEFAULT_WECOM_REPLY_PRESETS.map((preset) => ({ ...preset }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function sanitizeWecomReplyPresets(value: unknown): WecomReplyPreset[] {
  if (!Array.isArray(value)) {
    return []
  }
  const presets: WecomReplyPreset[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!isRecord(item)) {
      continue
    }
    if (typeof item.id !== 'string' || !item.id || seen.has(item.id)) {
      continue
    }
    if (typeof item.name !== 'string' || typeof item.instruction !== 'string') {
      continue
    }
    const name = item.name.slice(0, 40)
    if (!name.trim()) {
      continue
    }
    seen.add(item.id)
    presets.push({ id: item.id, name, instruction: item.instruction.slice(0, 4000) })
  }
  return presets
}

export function loadWecomReplyPresets(
  storage: StorageLike | null = defaultStorage()
): WecomReplyPreset[] {
  if (!storage) {
    return defaultWecomReplyPresets()
  }
  try {
    const parsed: unknown = JSON.parse(storage.getItem(PRESETS_STORAGE_KEY) ?? 'null')
    const presets = sanitizeWecomReplyPresets(parsed)
    return presets.length > 0 ? presets : defaultWecomReplyPresets()
  } catch {
    return defaultWecomReplyPresets()
  }
}

export function saveWecomReplyPresets(
  presets: readonly WecomReplyPreset[],
  storage: StorageLike | null = defaultStorage()
): void {
  try {
    storage?.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets))
  } catch {
    // A full or disabled localStorage only loses persistence, not the in-memory presets.
  }
}

export function loadSelectedWecomPresetId(
  presets: readonly WecomReplyPreset[],
  storage: StorageLike | null = defaultStorage()
): string {
  try {
    const stored = storage?.getItem(PRESET_ID_STORAGE_KEY)
    if (stored && presets.some((preset) => preset.id === stored)) {
      return stored
    }
  } catch {
    // Fall through to the first preset.
  }
  return presets[0]?.id ?? ''
}

export function saveSelectedWecomPresetId(
  presetId: string,
  storage: StorageLike | null = defaultStorage()
): void {
  try {
    storage?.setItem(PRESET_ID_STORAGE_KEY, presetId)
  } catch {
    // Ignore storage failures.
  }
}

export function wecomModelKey(ref: WecomAiModelRef): string {
  return `${ref.agentId}::${ref.modelId}`
}

export function parseWecomModelKey(key: string): WecomAiModelRef | null {
  const separator = key.indexOf('::')
  if (separator <= 0 || separator >= key.length - 2) {
    return null
  }
  const agentId = key.slice(0, separator)
  const modelId = key.slice(separator + 2)
  return agentId && modelId ? { agentId, modelId } : null
}

export function loadSelectedWecomModel(
  storage: StorageLike | null = defaultStorage()
): WecomAiModelRef | null {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(MODEL_STORAGE_KEY) ?? 'null')
    if (!isRecord(parsed)) {
      return null
    }
    return typeof parsed.agentId === 'string' &&
      parsed.agentId &&
      typeof parsed.modelId === 'string' &&
      parsed.modelId
      ? { agentId: parsed.agentId, modelId: parsed.modelId }
      : null
  } catch {
    return null
  }
}

export function saveSelectedWecomModel(
  ref: WecomAiModelRef | null,
  storage: StorageLike | null = defaultStorage()
): void {
  try {
    if (ref) {
      storage?.setItem(MODEL_STORAGE_KEY, JSON.stringify(ref))
    } else {
      storage?.setItem(MODEL_STORAGE_KEY, 'null')
    }
  } catch {
    // Ignore storage failures.
  }
}

/** The saved pick when the catalog still offers it, otherwise the catalog's default. */
export function resolveWecomModelSelection(
  catalog: WecomDraftAiCatalog | null,
  selected: WecomAiModelRef | null
): { agent: WecomDraftAiAgentOption; model: WecomDraftAiModelOption } | null {
  if (!catalog || catalog.agents.length === 0) {
    return null
  }
  if (selected) {
    const agent = catalog.agents.find((candidate) => candidate.id === selected.agentId)
    const model = agent?.models.find((candidate) => candidate.id === selected.modelId)
    if (agent && model) {
      return { agent, model }
    }
  }
  const agent =
    catalog.agents.find((candidate) => candidate.id === catalog.defaultAgentId) ?? catalog.agents[0]
  if (!agent) {
    return null
  }
  const model =
    agent.models.find((candidate) => candidate.id === catalog.defaultModelId) ??
    agent.models.find((candidate) => candidate.id === agent.defaultModelId) ??
    agent.models[0]
  return model ? { agent, model } : null
}

export function createWecomPresetId(existing: readonly { id: string }[]): string {
  let id = ''
  do {
    id = `preset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  } while (existing.some((preset) => preset.id === id))
  return id
}
