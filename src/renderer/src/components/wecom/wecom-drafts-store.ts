// The WeCom tab's state: the listener's pending drafts, plus the owner's unsaved edits kept apart
// from them so a poll never overwrites what is being typed.
import { useEffect } from 'react'
import { create } from 'zustand'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import type {
  WecomDraft,
  WecomDraftList,
  WecomDraftsFailureCode,
  WecomDraftsResult,
  WecomSentReply
} from '../../../../shared/wecom/wecom-drafts-contract'
import { countWecomPendingMessages } from './wecom-conversations'
import { WECOM_COPY } from './wecom-copy'

const REFRESH_INTERVAL_MS = 3000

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
  selectedConversationKey: string | null
  editByDraftId: Record<string, WecomDraftEdit>
  noteByDraftId: Record<string, WecomDraftNote>
  sendingDraftIds: Record<string, true>
}

export const useWecomDraftsStore = create<WecomDraftsState>(() => ({
  drafts: [],
  sentReplies: [],
  isSendToWecomEnabled: false,
  hasLoaded: false,
  loadError: null,
  loadErrorCode: null,
  isRefreshing: false,
  selectedConversationKey: null,
  editByDraftId: {},
  noteByDraftId: {},
  sendingDraftIds: {}
}))

const { getState, setState } = useWecomDraftsStore

// Bumped by every local change to the list, so a poll that began before it is dropped as stale.
let localChangeEpoch = 0
let isRefreshInFlight = false

function isWecomDraftsResult<T>(value: unknown): value is WecomDraftsResult<T> {
  return typeof value === 'object' && value !== null && 'ok' in value
}

async function callWecomBridge<T>(
  request: () => Promise<WecomDraftsResult<T>>
): Promise<WecomDraftsResult<T>> {
  try {
    const result: unknown = await request()
    if (isWecomDraftsResult<T>(result)) {
      return result
    }
  } catch {
    // Falls through: a rejected invoke and a client without this bridge read the same to the owner.
  }
  return { ok: false, code: 'unreachable', error: WECOM_COPY.bridgeUnavailable }
}

function withoutKey<V>(record: Record<string, V>, key: string): Record<string, V> {
  const { [key]: _removed, ...rest } = record
  return rest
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
    editByDraftId: keepKeys(state.editByDraftId, liveDraftIds),
    noteByDraftId: keepKeys(state.noteByDraftId, liveDraftIds),
    sendingDraftIds: keepKeys(state.sendingDraftIds, liveDraftIds)
  }))
}

export async function refreshWecomDrafts(): Promise<void> {
  if (isRefreshInFlight) {
    return
  }
  isRefreshInFlight = true
  setState({ isRefreshing: true })
  const epochAtStart = localChangeEpoch
  try {
    const result = await callWecomBridge(() => window.api.wecomDrafts.list())
    if (epochAtStart !== localChangeEpoch) {
      return
    }
    if (result.ok) {
      applyDraftList(result.data)
    } else {
      setState({ loadError: result.error, loadErrorCode: result.code, isRefreshing: false })
    }
  } finally {
    isRefreshInFlight = false
    setState({ isRefreshing: false })
  }
}

function setDraftNote(draftId: string, note: WecomDraftNote): void {
  setState((state) => ({ noteByDraftId: { ...state.noteByDraftId, [draftId]: note } }))
}

function removeDraftLocally(draftId: string): void {
  localChangeEpoch += 1
  setState((state) => ({
    drafts: state.drafts.filter((draft) => draft.id !== draftId),
    editByDraftId: withoutKey(state.editByDraftId, draftId),
    noteByDraftId: withoutKey(state.noteByDraftId, draftId),
    sendingDraftIds: withoutKey(state.sendingDraftIds, draftId)
  }))
}

function currentDraftText(draftId: string): string | null {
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
  localChangeEpoch += 1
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

/** Sends the text on screen to WeCom for real, with no confirmation step (the owner's choice). */
export async function sendWecomDraft(draftId: string): Promise<void> {
  const text = currentDraftText(draftId)
  const state = getState()
  if (text === null || !state.isSendToWecomEnabled || state.sendingDraftIds[draftId]) {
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
    window.api.wecomDrafts.send({ id: draftId, draft: text })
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

let activePollerCount = 0
let stopPolling: (() => void) | null = null

/** Refreshes every 3 seconds while any caller is active; one shared timer that pauses while hidden. */
export function useWecomDraftsPolling(isActive: boolean): void {
  useEffect(() => {
    if (!isActive) {
      return
    }
    activePollerCount += 1
    if (activePollerCount === 1) {
      stopPolling = installWindowVisibilityInterval({
        run: () => void refreshWecomDrafts(),
        intervalMs: REFRESH_INTERVAL_MS,
        slowWhileUnfocused: true
      })
    }
    return () => {
      activePollerCount -= 1
      if (activePollerCount === 0 && stopPolling) {
        stopPolling()
        stopPolling = null
      }
    }
  }, [isActive])
}

/** The tab's badge: polls while the bot page's sidebar shows, whichever tab is open. */
export function useWecomPendingMessageCount(isActive: boolean): number {
  useWecomDraftsPolling(isActive)
  return useWecomDraftsStore((state) => (isActive ? countWecomPendingMessages(state.drafts) : 0))
}
