// The WeCom tab's state: the listener's pending drafts, plus the owner's unsaved edits kept apart
// from them so a poll never overwrites what is being typed.
import { create } from 'zustand'
import type {
  WecomDraft,
  WecomDraftAiCatalog,
  WecomDraftList,
  WecomDraftsFailureCode,
  WecomSentReply
} from '../../../../shared/wecom/wecom-drafts-contract'
import {
  loadSelectedWecomModel,
  loadSelectedWecomPresetId,
  loadWecomReplyPresets,
  type WecomAiModelRef,
  type WecomReplyPreset
} from './wecom-ai-settings'
import { callWecomBridge, withoutKey } from './wecom-drafts-bridge-client'
import { WECOM_COPY } from './wecom-copy'

/** `baseText` is the listener's draft when editing began; only a text that differs is saved. */
export type WecomDraftEdit = { text: string; baseText: string }
export type WecomDraftNote = { tone: 'neutral' | 'success' | 'danger'; text: string }

type WecomDraftsState = {
  drafts: WecomDraft[]
  sentReplies: WecomSentReply[]
  isSendToWecomEnabled: boolean
  hasLoaded: boolean
  loadError: string | null
  /** Why the listener cannot be read: a missing token or unreachable port means "not connected". */
  loadErrorCode: WecomDraftsFailureCode | null
  isRefreshing: boolean
  /** When the listener last answered successfully; survives a later disconnect. */
  lastConnectedAt: number | null
  isReconnecting: boolean
  /** Set only when the owner's manual reconnect attempt failed; cleared by any success. */
  reconnectFailed: boolean
  selectedConversationKey: string | null
  editByDraftId: Record<string, WecomDraftEdit>
  noteByDraftId: Record<string, WecomDraftNote>
  sendingDraftIds: Record<string, true>
  suggestingDraftIds: Record<string, true>
  /** Outbound images waiting on the send button, as data URLs, at most `WECOM_SEND_MAX_IMAGES`. */
  draftImagesByDraftId: Record<string, string[]>
  aiCatalog: WecomDraftAiCatalog | null
  aiCatalogError: string | null
  isLoadingAiCatalog: boolean
  replyPresets: WecomReplyPreset[]
  selectedPresetId: string
  selectedAiModel: WecomAiModelRef | null
}

export const useWecomDraftsStore = create<WecomDraftsState>(() => {
  const replyPresets = loadWecomReplyPresets()
  return {
    drafts: [],
    sentReplies: [],
    isSendToWecomEnabled: false,
    hasLoaded: false,
    loadError: null,
    loadErrorCode: null,
    isRefreshing: false,
    lastConnectedAt: null,
    isReconnecting: false,
    reconnectFailed: false,
    selectedConversationKey: null,
    editByDraftId: {},
    noteByDraftId: {},
    sendingDraftIds: {},
    suggestingDraftIds: {},
    draftImagesByDraftId: {},
    aiCatalog: null,
    aiCatalogError: null,
    isLoadingAiCatalog: false,
    replyPresets,
    selectedPresetId: loadSelectedWecomPresetId(replyPresets),
    selectedAiModel: loadSelectedWecomModel()
  }
})

const { getState, setState } = useWecomDraftsStore

// Bumped by every local change to the list, so a poll that began before it is dropped as stale.
let localChangeEpoch = 0
type ActiveListRequest = { id: number; isManual: boolean }
let nextRequestId = 0
let latestRequestId = 0
let activeRequest: ActiveListRequest | null = null

export function noteLocalChange(): void {
  localChangeEpoch += 1
}

function keepKeys<V>(record: Record<string, V>, liveKeys: ReadonlySet<string>): Record<string, V> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => liveKeys.has(key)))
}

function applyDraftList(list: WecomDraftList): void {
  const liveDraftIds = new Set(list.drafts.map((draft) => draft.id))
  setState((state) => ({
    drafts: list.drafts,
    sentReplies: list.sentReplies,
    isSendToWecomEnabled: list.isSendToWecomEnabled,
    hasLoaded: true,
    loadError: null,
    loadErrorCode: null,
    isRefreshing: false,
    lastConnectedAt: Date.now(),
    isReconnecting: false,
    reconnectFailed: false,
    editByDraftId: keepKeys(state.editByDraftId, liveDraftIds),
    noteByDraftId: keepKeys(state.noteByDraftId, liveDraftIds),
    sendingDraftIds: keepKeys(state.sendingDraftIds, liveDraftIds),
    suggestingDraftIds: keepKeys(state.suggestingDraftIds, liveDraftIds),
    draftImagesByDraftId: keepKeys(state.draftImagesByDraftId, liveDraftIds)
  }))
}

async function requestDraftList(isManual: boolean): Promise<void> {
  nextRequestId += 1
  const requestId = nextRequestId
  latestRequestId = requestId
  activeRequest = { id: requestId, isManual }
  setState(
    isManual
      ? { isRefreshing: true, isReconnecting: true, reconnectFailed: false }
      : { isRefreshing: true }
  )
  const epochAtStart = localChangeEpoch
  try {
    const result = await callWecomBridge(() => window.api.wecomDrafts.list())
    if (requestId !== latestRequestId) {
      return
    }
    if (result.ok) {
      if (epochAtStart === localChangeEpoch) {
        applyDraftList(result.data)
      } else {
        // A local edit happened meanwhile: keep the edited drafts, only record that the listener answered.
        setState({
          hasLoaded: true,
          loadError: null,
          loadErrorCode: null,
          lastConnectedAt: Date.now(),
          isRefreshing: false,
          isReconnecting: false,
          reconnectFailed: false
        })
      }
      return
    }
    setState(
      isManual
        ? {
            loadError: result.error,
            loadErrorCode: result.code,
            isRefreshing: false,
            isReconnecting: false,
            reconnectFailed: true
          }
        : {
            loadError: result.error,
            loadErrorCode: result.code,
            isRefreshing: false,
            isReconnecting: false
          }
    )
  } finally {
    if (requestId === latestRequestId) {
      activeRequest = null
      setState({ isRefreshing: false, isReconnecting: false })
    }
  }
}

export async function refreshWecomDrafts(): Promise<void> {
  if (activeRequest !== null) {
    return
  }
  await requestDraftList(false)
}

/** Manual reconnect: probes the listener now, even when the 3s poll already has a request in flight. */
export async function reconnectWecomDrafts(): Promise<void> {
  if (activeRequest?.isManual) {
    return
  }
  await requestDraftList(true)
}

function setDraftNote(draftId: string, note: WecomDraftNote): void {
  setState((state) => ({ noteByDraftId: { ...state.noteByDraftId, [draftId]: note } }))
}

export function noteWecomDraft(draftId: string, note: WecomDraftNote): void {
  setDraftNote(draftId, note)
}

function removeDraftLocally(draftId: string): void {
  noteLocalChange()
  setState((state) => ({
    drafts: state.drafts.filter((draft) => draft.id !== draftId),
    editByDraftId: withoutKey(state.editByDraftId, draftId),
    noteByDraftId: withoutKey(state.noteByDraftId, draftId),
    sendingDraftIds: withoutKey(state.sendingDraftIds, draftId),
    suggestingDraftIds: withoutKey(state.suggestingDraftIds, draftId),
    draftImagesByDraftId: withoutKey(state.draftImagesByDraftId, draftId)
  }))
}

export function currentDraftText(draftId: string): string | null {
  const state = getState()
  const draft = state.drafts.find((candidate) => candidate.id === draftId)
  return draft ? (state.editByDraftId[draftId]?.text ?? draft.draft) : null
}

export function selectWecomConversation(conversationKey: string | null): void {
  setState({ selectedConversationKey: conversationKey })
}

/** Pins the shown text while the field has focus, so a poll cannot change it under the cursor. */
export function beginWecomDraftEdit(draftId: string): void {
  const text = currentDraftText(draftId)
  if (text === null || getState().editByDraftId[draftId]) {
    return
  }
  setState((state) => ({
    editByDraftId: { ...state.editByDraftId, [draftId]: { text, baseText: text } }
  }))
}

export function changeWecomDraftText(draftId: string, text: string): void {
  const baseText = getState().editByDraftId[draftId]?.baseText ?? currentDraftText(draftId)
  if (baseText === null) {
    return
  }
  setState((state) => ({
    editByDraftId: { ...state.editByDraftId, [draftId]: { text, baseText } }
  }))
}

/** On blur: saves a changed text; an untouched one is released to follow the listener again. */
export async function commitWecomDraftEdit(draftId: string): Promise<void> {
  const edit = getState().editByDraftId[draftId]
  if (!edit) {
    return
  }
  if (edit.text === edit.baseText) {
    setState((state) => ({ editByDraftId: withoutKey(state.editByDraftId, draftId) }))
    return
  }
  const savedText = edit.text
  const result = await callWecomBridge(() =>
    window.api.wecomDrafts.save({ id: draftId, draft: savedText })
  )
  if (!result.ok) {
    setDraftNote(draftId, { tone: 'danger', text: WECOM_COPY.saveFailed(result.error) })
    return
  }
  noteLocalChange()
  setState((state) => {
    const latestEdit = state.editByDraftId[draftId]
    return {
      drafts: state.drafts.map((draft) =>
        draft.id === draftId ? { ...draft, draft: savedText } : draft
      ),
      // Typed on during the save: keep that text, now measured against what was saved.
      editByDraftId:
        latestEdit && latestEdit.text !== savedText
          ? { ...state.editByDraftId, [draftId]: { text: latestEdit.text, baseText: savedText } }
          : withoutKey(state.editByDraftId, draftId)
    }
  })
  setDraftNote(draftId, { tone: 'success', text: WECOM_COPY.saved })
}

export async function copyWecomDraft(draftId: string): Promise<void> {
  const text = currentDraftText(draftId)
  if (text === null) {
    return
  }
  try {
    await window.api.ui.writeClipboardText(text)
    setDraftNote(draftId, { tone: 'success', text: WECOM_COPY.copied })
  } catch {
    setDraftNote(draftId, { tone: 'danger', text: WECOM_COPY.copyFailed })
  }
}

/** Sends the draft text and any attached images to WeCom for real, with no confirmation step (the owner's choice). */
export async function sendWecomDraft(draftId: string): Promise<void> {
  const text = currentDraftText(draftId)
  const state = getState()
  if (text === null || !state.isSendToWecomEnabled || state.sendingDraftIds[draftId]) {
    return
  }
  const images = state.draftImagesByDraftId[draftId] ?? []
  if (!text.trim() && images.length === 0) {
    setDraftNote(draftId, { tone: 'danger', text: WECOM_COPY.draftEmpty })
    return
  }
  setState((current) => ({
    sendingDraftIds: { ...current.sendingDraftIds, [draftId]: true },
    noteByDraftId: {
      ...current.noteByDraftId,
      [draftId]: { tone: 'neutral', text: WECOM_COPY.sending }
    }
  }))
  const result = await callWecomBridge(() =>
    window.api.wecomDrafts.send({
      id: draftId,
      draft: text,
      ...(images.length > 0 ? { imageDataUrls: images } : {})
    })
  )
  if (result.ok) {
    removeDraftLocally(draftId)
    return
  }
  setState((current) => ({ sendingDraftIds: withoutKey(current.sendingDraftIds, draftId) }))
  setDraftNote(draftId, {
    tone: 'danger',
    text: result.code === 'timeout' ? WECOM_COPY.sendTimedOut : WECOM_COPY.sendFailed(result.error)
  })
}

export async function markWecomDraftDone(draftId: string): Promise<void> {
  const result = await callWecomBridge(() => window.api.wecomDrafts.done({ id: draftId }))
  if (result.ok) {
    removeDraftLocally(draftId)
  } else {
    setDraftNote(draftId, { tone: 'danger', text: WECOM_COPY.markDoneFailed(result.error) })
  }
}
