// The WeCom tab's AI reply preset, model selection, image attachment and suggestion actions.
import {
  createWecomPresetId,
  parseWecomModelKey,
  resolveWecomModelSelection,
  saveSelectedWecomModel,
  saveSelectedWecomPresetId,
  saveWecomReplyPresets,
  type WecomReplyPreset
} from './wecom-ai-settings'
import { callWecomBridge, withoutKey } from './wecom-drafts-bridge-client'
import {
  currentDraftText,
  noteLocalChange,
  noteWecomDraft,
  useWecomDraftsStore
} from './wecom-drafts-store'
import { WECOM_COPY } from './wecom-copy'
import { outboundImageError, WECOM_SEND_MAX_IMAGES } from './wecom-outbound-images'

const { getState, setState } = useWecomDraftsStore
let isAiCatalogRequestInFlight = false

export function selectWecomReplyPreset(presetId: string): void {
  if (!getState().replyPresets.some((preset) => preset.id === presetId)) {
    return
  }
  saveSelectedWecomPresetId(presetId)
  setState({ selectedPresetId: presetId })
}

export function addWecomReplyPreset(): string {
  const state = getState()
  const id = createWecomPresetId(state.replyPresets)
  const preset: WecomReplyPreset = {
    id,
    name: WECOM_COPY.newPresetName,
    instruction: ''
  }
  const replyPresets = [...state.replyPresets, preset]
  saveWecomReplyPresets(replyPresets)
  saveSelectedWecomPresetId(id)
  setState({ replyPresets, selectedPresetId: id })
  return id
}

export function changeWecomReplyPreset(
  presetId: string,
  patch: Partial<Pick<WecomReplyPreset, 'name' | 'instruction'>>
): void {
  const state = getState()
  let changed = false
  const replyPresets = state.replyPresets.map((preset) => {
    if (preset.id !== presetId) {
      return preset
    }
    changed = true
    return {
      ...preset,
      ...(patch.name !== undefined ? { name: patch.name.slice(0, 40) } : {}),
      ...(patch.instruction !== undefined ? { instruction: patch.instruction.slice(0, 4000) } : {})
    }
  })
  if (!changed) {
    return
  }
  saveWecomReplyPresets(replyPresets)
  setState({ replyPresets })
}

export function deleteWecomReplyPreset(presetId: string): void {
  const state = getState()
  if (
    state.replyPresets.length <= 1 ||
    !state.replyPresets.some((preset) => preset.id === presetId)
  ) {
    return
  }
  const replyPresets = state.replyPresets.filter((preset) => preset.id !== presetId)
  const selectedPresetId =
    state.selectedPresetId === presetId ? replyPresets[0].id : state.selectedPresetId
  saveWecomReplyPresets(replyPresets)
  saveSelectedWecomPresetId(selectedPresetId)
  setState({ replyPresets, selectedPresetId })
}

export async function loadWecomAiCatalog(): Promise<void> {
  if (isAiCatalogRequestInFlight) {
    return
  }
  isAiCatalogRequestInFlight = true
  setState({ isLoadingAiCatalog: true })
  try {
    const result = await callWecomBridge(() => window.api.wecomDrafts.aiCatalog())
    if (!result.ok) {
      setState({ aiCatalogError: result.error, isLoadingAiCatalog: false })
      return
    }
    const effective = resolveWecomModelSelection(result.data, getState().selectedAiModel)
    if (effective) {
      const next = { agentId: effective.agent.id, modelId: effective.model.id }
      const current = getState().selectedAiModel
      if (!current || current.agentId !== next.agentId || current.modelId !== next.modelId) {
        saveSelectedWecomModel(next)
      }
      setState({
        aiCatalog: result.data,
        aiCatalogError: null,
        isLoadingAiCatalog: false,
        selectedAiModel: next
      })
    } else {
      setState({
        aiCatalog: result.data,
        aiCatalogError: null,
        isLoadingAiCatalog: false
      })
    }
  } finally {
    isAiCatalogRequestInFlight = false
  }
}

export function selectWecomAiModel(key: string): void {
  const ref = parseWecomModelKey(key)
  if (!ref) {
    return
  }
  saveSelectedWecomModel(ref)
  setState({ selectedAiModel: ref })
}

export function addWecomDraftImage(draftId: string, dataUrl: string): boolean {
  const error = outboundImageError(dataUrl)
  if (error === 'type') {
    noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.imageInvalidType })
    return false
  }
  if (error === 'size') {
    noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.imageTooLarge })
    return false
  }
  const existing = getState().draftImagesByDraftId[draftId] ?? []
  if (existing.length >= WECOM_SEND_MAX_IMAGES) {
    noteWecomDraft(draftId, {
      tone: 'danger',
      text: WECOM_COPY.imageTooMany(WECOM_SEND_MAX_IMAGES)
    })
    return false
  }
  setState((state) => ({
    draftImagesByDraftId: {
      ...state.draftImagesByDraftId,
      [draftId]: [...existing, dataUrl]
    }
  }))
  return true
}

export function removeWecomDraftImage(draftId: string, index: number): void {
  setState((state) => {
    const existing = state.draftImagesByDraftId[draftId] ?? []
    if (index < 0 || index >= existing.length) {
      return state
    }
    const next = existing.filter((_, itemIndex) => itemIndex !== index)
    return next.length > 0
      ? { draftImagesByDraftId: { ...state.draftImagesByDraftId, [draftId]: next } }
      : { draftImagesByDraftId: withoutKey(state.draftImagesByDraftId, draftId) }
  })
}

/** Asks Orca's main process to draft a reply with the selected preset and model, then saves it as the draft. */
export async function suggestWecomDraft(draftId: string): Promise<void> {
  const state = getState()
  const draft = state.drafts.find((candidate) => candidate.id === draftId)
  if (!draft || state.suggestingDraftIds[draftId]) {
    return
  }
  const preset = state.replyPresets.find((candidate) => candidate.id === state.selectedPresetId)
  if (!preset || !preset.instruction.trim()) {
    noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.presetInstructionEmpty })
    return
  }
  if (state.aiCatalog === null) {
    if (!state.isLoadingAiCatalog) {
      void loadWecomAiCatalog()
    }
    noteWecomDraft(draftId, { tone: 'neutral', text: WECOM_COPY.modelsLoading })
    return
  }
  const selection = resolveWecomModelSelection(state.aiCatalog, state.selectedAiModel)
  if (!selection) {
    noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.generateNeedsModel })
    return
  }
  const baseDraftText = draft.draft
  const currentDraft = currentDraftText(draftId) ?? baseDraftText
  setState((current) => ({
    suggestingDraftIds: { ...current.suggestingDraftIds, [draftId]: true },
    noteByDraftId: {
      ...current.noteByDraftId,
      [draftId]: { tone: 'neutral', text: WECOM_COPY.generatingSuggestion }
    }
  }))
  const result = await callWecomBridge(() =>
    window.api.wecomDrafts.suggest({
      senderName: draft.senderName || WECOM_COPY.unknownSender,
      messages: draft.messages.map((message) => ({
        receivedAt: message.receivedAt,
        text: message.text
      })),
      presetName: preset.name.trim() || WECOM_COPY.defaultPresetName,
      presetInstruction: preset.instruction,
      currentDraft,
      agentId: selection.agent.id,
      model: selection.model.id
    })
  )
  setState((current) => ({
    suggestingDraftIds: withoutKey(current.suggestingDraftIds, draftId)
  }))
  if (!getState().drafts.some((candidate) => candidate.id === draftId)) {
    return
  }
  if (!result.ok) {
    noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.generateFailed(result.error) })
    if (result.code === 'ai-unavailable' || result.code === 'invalid-input') {
      void loadWecomAiCatalog()
    }
    return
  }
  const suggestionText = result.data.text
  const saved = await callWecomBridge(() =>
    window.api.wecomDrafts.save({ id: draftId, draft: suggestionText })
  )
  if (!saved.ok) {
    setState((current) => ({
      editByDraftId: {
        ...current.editByDraftId,
        [draftId]: { text: suggestionText, baseText: baseDraftText }
      }
    }))
    noteWecomDraft(draftId, {
      tone: 'danger',
      text: WECOM_COPY.suggestionSaveFailed(saved.error)
    })
    return
  }
  noteLocalChange()
  setState((current) => {
    const latestEdit = current.editByDraftId[draftId]
    return {
      drafts: current.drafts.map((item) =>
        item.id === draftId ? { ...item, draft: suggestionText } : item
      ),
      editByDraftId:
        latestEdit && latestEdit.text !== suggestionText
          ? {
              ...current.editByDraftId,
              [draftId]: { text: latestEdit.text, baseText: suggestionText }
            }
          : withoutKey(current.editByDraftId, draftId)
    }
  })
  noteWecomDraft(draftId, {
    tone: 'success',
    text: WECOM_COPY.suggestionReady(result.data.agentLabel, selection.model.label)
  })
}
