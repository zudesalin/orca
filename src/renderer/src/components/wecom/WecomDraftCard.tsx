// The unanswered messages from one person with their AI-drafted reply: editable, then sent to WeChat.
import { useRef, useState } from 'react'
import { Check, Copy, ImagePlus, Loader2, Settings2, Sparkles, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/class-names'
import type { WecomDraft } from '../../../../shared/wecom/wecom-drafts-contract'
import { resolveWecomModelSelection, wecomModelKey } from './wecom-ai-settings'
import { WECOM_COPY } from './wecom-copy'
import {
  addWecomDraftImage,
  loadWecomAiCatalog,
  removeWecomDraftImage,
  selectWecomAiModel,
  selectWecomReplyPreset,
  suggestWecomDraft
} from './wecom-draft-ai-actions'
import {
  beginWecomDraftEdit,
  changeWecomDraftText,
  commitWecomDraftEdit,
  copyWecomDraft,
  markWecomDraftDone,
  noteWecomDraft,
  sendWecomDraft,
  useWecomDraftsStore,
  type WecomDraftNote
} from './wecom-drafts-store'
import { attachOutboundImageFiles, buildOutboundImageEntries } from './wecom-outbound-images'
import { WecomPresetManagerDialog } from './WecomPresetManagerDialog'
import { WecomReceivedMessages } from './WecomReceivedMessages'

const NOTE_TONE_CLASS: Record<WecomDraftNote['tone'], string> = {
  neutral: 'text-muted-foreground',
  success: 'text-emerald-600 dark:text-emerald-400',
  danger: 'text-destructive'
}

function addPickedImages(draftId: string, files: FileList | null, resetInput: () => void): void {
  void attachOutboundImageFiles({
    files,
    resetInput,
    onReadFailed: () =>
      noteWecomDraft(draftId, { tone: 'danger', text: WECOM_COPY.imageReadFailed }),
    addImage: (dataUrl) => addWecomDraftImage(draftId, dataUrl)
  })
}

export function WecomDraftCard({ draft }: { draft: WecomDraft }): React.JSX.Element {
  const editedText = useWecomDraftsStore((state) => state.editByDraftId[draft.id]?.text)
  const note = useWecomDraftsStore((state) => state.noteByDraftId[draft.id])
  const isSending = useWecomDraftsStore((state) => state.sendingDraftIds[draft.id] === true)
  const isSuggesting = useWecomDraftsStore((state) => state.suggestingDraftIds[draft.id] === true)
  const isSendToWecomEnabled = useWecomDraftsStore((state) => state.isSendToWecomEnabled)
  const outboundImages = useWecomDraftsStore((state) => state.draftImagesByDraftId[draft.id])
  const replyPresets = useWecomDraftsStore((state) => state.replyPresets)
  const selectedPresetId = useWecomDraftsStore((state) => state.selectedPresetId)
  const aiCatalog = useWecomDraftsStore((state) => state.aiCatalog)
  const aiCatalogError = useWecomDraftsStore((state) => state.aiCatalogError)
  const isLoadingAiCatalog = useWecomDraftsStore((state) => state.isLoadingAiCatalog)
  const selectedAiModel = useWecomDraftsStore((state) => state.selectedAiModel)
  const [isPresetManagerOpen, setIsPresetManagerOpen] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const senderName = draft.senderName || WECOM_COPY.unknownSender
  const selectedPreset =
    replyPresets.find((preset) => preset.id === selectedPresetId) ?? replyPresets[0]
  const effectiveModel = resolveWecomModelSelection(aiCatalog, selectedAiModel)
  const modelValue = effectiveModel
    ? wecomModelKey({ agentId: effectiveModel.agent.id, modelId: effectiveModel.model.id })
    : ''
  const presetInstructionReady = Boolean(selectedPreset?.instruction.trim())
  const generateDisabledReason = !effectiveModel
    ? aiCatalog === null
      ? WECOM_COPY.modelsLoading
      : aiCatalog.agents.length === 0
        ? WECOM_COPY.modelsUnavailableHint
        : WECOM_COPY.generateNeedsModel
    : !presetInstructionReady
      ? WECOM_COPY.presetInstructionEmpty
      : undefined

  return (
    <section className="mb-4 flex flex-col gap-2" data-wecom-draft={draft.id}>
      <WecomReceivedMessages messages={draft.messages} />
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5">
        <Textarea
          aria-label={WECOM_COPY.replyField}
          placeholder={WECOM_COPY.replyPlaceholder}
          className="min-h-20 resize-y"
          value={editedText ?? draft.draft}
          onFocus={() => beginWecomDraftEdit(draft.id)}
          onChange={(event) => changeWecomDraftText(draft.id, event.target.value)}
          onBlur={() => void commitWecomDraftEdit(draft.id)}
        />
        {outboundImages && outboundImages.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {buildOutboundImageEntries(outboundImages).map(({ key, dataUrl, index }) => (
              <div key={key} className="relative">
                <img
                  src={dataUrl}
                  alt={WECOM_COPY.outboundImageAlt(index)}
                  className="size-16 rounded-md border border-border object-cover"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="icon-xs"
                  className="absolute -top-1.5 -right-1.5 size-5"
                  aria-label={WECOM_COPY.imageRemove}
                  title={WECOM_COPY.imageRemove}
                  onClick={() => removeWecomDraftImage(draft.id, index)}
                >
                  <X />
                </Button>
              </div>
            ))}
          </div>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <Select value={selectedPreset?.id} onValueChange={selectWecomReplyPreset}>
            <SelectTrigger
              size="xs"
              className="min-w-0 flex-1 basis-28"
              aria-label={WECOM_COPY.aiPresetLabel}
            >
              <SelectValue placeholder={WECOM_COPY.presetPlaceholder} />
            </SelectTrigger>
            <SelectContent>
              {replyPresets.map((preset) => (
                <SelectItem key={preset.id} value={preset.id}>
                  {preset.name.trim() || WECOM_COPY.newPresetName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost-muted"
            aria-label={WECOM_COPY.managePresets}
            title={WECOM_COPY.managePresets}
            onClick={() => setIsPresetManagerOpen(true)}
          >
            <Settings2 />
          </Button>
          <Select
            value={modelValue || undefined}
            onValueChange={selectWecomAiModel}
            onOpenChange={(open) => {
              if (
                open &&
                !isLoadingAiCatalog &&
                (aiCatalog === null || aiCatalog.agents.length === 0)
              ) {
                void loadWecomAiCatalog()
              }
            }}
          >
            <SelectTrigger
              size="xs"
              className="min-w-0 flex-1 basis-36"
              aria-label={WECOM_COPY.modelLabel}
              title={
                aiCatalog !== null && aiCatalog.agents.length === 0
                  ? WECOM_COPY.modelsUnavailableHint
                  : undefined
              }
              disabled={
                (isLoadingAiCatalog && aiCatalog === null) ||
                (aiCatalog !== null && aiCatalog.agents.length === 0)
              }
            >
              <SelectValue
                placeholder={
                  aiCatalog === null
                    ? WECOM_COPY.modelsLoading
                    : aiCatalog.agents.length === 0
                      ? WECOM_COPY.modelsUnavailable
                      : WECOM_COPY.modelPlaceholder
                }
              />
            </SelectTrigger>
            <SelectContent>
              {aiCatalog?.agents.map((agent) => (
                <SelectGroup key={agent.id}>
                  <SelectLabel>{agent.label}</SelectLabel>
                  {agent.models.map((model) => (
                    <SelectItem
                      key={model.id}
                      value={wecomModelKey({ agentId: agent.id, modelId: model.id })}
                      description={model.description}
                    >
                      {model.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={isSuggesting || generateDisabledReason !== undefined}
            title={generateDisabledReason}
            onClick={() => void suggestWecomDraft(draft.id)}
          >
            {isSuggesting ? <Loader2 className="animate-spin" /> : <Sparkles />}
            {isSuggesting ? WECOM_COPY.generatingSuggestion : WECOM_COPY.generateSuggestion}
          </Button>
        </div>
        {aiCatalog !== null && aiCatalog.agents.length === 0 && !aiCatalogError ? (
          <div className="text-2xs text-muted-foreground" role="status">
            {WECOM_COPY.modelsUnavailableHint}
          </div>
        ) : null}
        {aiCatalogError ? (
          <div className="text-2xs text-destructive" role="alert">
            {WECOM_COPY.modelsLoadFailed(aiCatalogError)}
          </div>
        ) : null}
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            className="min-w-0 flex-1"
            disabled={!isSendToWecomEnabled || isSending || isSuggesting}
            title={
              isSendToWecomEnabled ? WECOM_COPY.sendTo(senderName) : WECOM_COPY.sendUnavailable
            }
            onClick={() => void sendWecomDraft(draft.id)}
          >
            {isSending ? WECOM_COPY.sending : WECOM_COPY.send}
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={WECOM_COPY.imageAttach}
            title={WECOM_COPY.imageAttach}
            disabled={isSending || isSuggesting}
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={WECOM_COPY.copy}
            title={WECOM_COPY.copy}
            onClick={() => void copyWecomDraft(draft.id)}
          >
            <Copy />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={WECOM_COPY.markDone}
            title={WECOM_COPY.markDone}
            disabled={isSending || isSuggesting}
            onClick={() => void markWecomDraftDone(draft.id)}
          >
            <Check />
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            multiple
            className="hidden"
            onChange={(event) => {
              const input = event.currentTarget
              addPickedImages(draft.id, input.files, () => {
                input.value = ''
              })
            }}
          />
        </div>
        {note?.text ? (
          <div
            className={cn('text-2xs', NOTE_TONE_CLASS[note.tone])}
            role={note.tone === 'danger' ? 'alert' : 'status'}
          >
            {note.text}
          </div>
        ) : null}
      </div>
      <WecomPresetManagerDialog open={isPresetManagerOpen} onOpenChange={setIsPresetManagerOpen} />
    </section>
  )
}
