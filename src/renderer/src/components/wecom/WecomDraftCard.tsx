// The unanswered messages from one person with their AI-drafted reply: editable, then copied, sent to WeCom, or dismissed.
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/class-names'
import type { WecomDraft } from '../../../../shared/wecom/wecom-drafts-contract'
import { formatWecomReceivedAt } from './wecom-conversations'
import { WECOM_COPY } from './wecom-copy'
import {
  beginWecomDraftEdit,
  changeWecomDraftText,
  commitWecomDraftEdit,
  copyWecomDraft,
  markWecomDraftDone,
  sendWecomDraft,
  useWecomDraftsStore,
  type WecomDraftNote
} from './wecom-drafts-store'

const NOTE_TONE_CLASS: Record<WecomDraftNote['tone'], string> = {
  neutral: 'text-muted-foreground',
  success: 'text-emerald-600 dark:text-emerald-400',
  danger: 'text-destructive'
}

export function WecomDraftCard({ draft }: { draft: WecomDraft }): React.JSX.Element {
  const editedText = useWecomDraftsStore((state) => state.editByDraftId[draft.id]?.text)
  const note = useWecomDraftsStore((state) => state.noteByDraftId[draft.id])
  const isSending = useWecomDraftsStore((state) => state.sendingDraftIds[draft.id] === true)
  const isSendToWecomEnabled = useWecomDraftsStore((state) => state.isSendToWecomEnabled)
  const senderName = draft.senderName || WECOM_COPY.unknownSender
  return (
    <section className="mb-4 flex flex-col gap-2" data-wecom-draft={draft.id}>
      {draft.messages.map((message, messageIndex) => (
        // The listener's message list is append-only within one draft, so the position is a stable key.
        <div key={messageIndex} className="flex flex-col gap-2">
          <div className="text-center text-2xs text-muted-foreground">
            {formatWecomReceivedAt(message.receivedAt)}
          </div>
          <div className="max-w-[92%] self-start rounded-lg rounded-tl-sm bg-muted px-2.5 py-2 text-xs break-words whitespace-pre-wrap">
            {message.text}
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-2 rounded-lg border border-border bg-card p-2.5">
        <div className="text-2xs text-muted-foreground">{WECOM_COPY.replyHeading}</div>
        <Textarea
          aria-label={WECOM_COPY.replyField}
          className="min-h-24 resize-y px-2.5 text-xs md:text-xs"
          value={editedText ?? draft.draft}
          onFocus={() => beginWecomDraftEdit(draft.id)}
          onChange={(event) => changeWecomDraftText(draft.id, event.target.value)}
          onBlur={() => void commitWecomDraftEdit(draft.id)}
        />
        <div className="flex flex-wrap gap-2">
          <Button size="xs" onClick={() => void copyWecomDraft(draft.id)}>
            {WECOM_COPY.copy}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!isSendToWecomEnabled || isSending}
            title={
              isSendToWecomEnabled ? WECOM_COPY.sendTo(senderName) : WECOM_COPY.sendUnavailable
            }
            onClick={() => void sendWecomDraft(draft.id)}
          >
            {WECOM_COPY.send}
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={isSending}
            onClick={() => void markWecomDraftDone(draft.id)}
          >
            {WECOM_COPY.markDone}
          </Button>
        </div>
        <div
          className={cn('min-h-4 text-2xs', NOTE_TONE_CLASS[note?.tone ?? 'neutral'])}
          role="status"
        >
          {note?.text}
        </div>
      </div>
    </section>
  )
}
