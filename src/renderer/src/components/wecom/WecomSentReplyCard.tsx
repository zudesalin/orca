// A past exchange, read-only: the messages the owner answered from this tab and the reply that went out.
import type { WecomSentReply } from '../../../../shared/wecom/wecom-drafts-contract'
import { formatWecomMessageTime } from './wecom-conversations'
import { WECOM_COPY } from './wecom-copy'
import { WecomReceivedMessages } from './WecomReceivedMessages'

export function WecomSentReplyCard({
  sentReply
}: {
  sentReply: WecomSentReply
}): React.JSX.Element {
  return (
    <section className="mb-4 flex flex-col gap-2" data-wecom-sent-reply={sentReply.id}>
      <WecomReceivedMessages messages={sentReply.messages} />
      <div className="text-center text-2xs text-muted-foreground">
        {formatWecomMessageTime(sentReply.sentAt)}
      </div>
      <div
        aria-label={WECOM_COPY.sentReplyLabel}
        className="max-w-[92%] self-end rounded-lg rounded-tr-sm bg-primary px-2.5 py-2 text-xs break-words whitespace-pre-wrap text-primary-foreground"
      >
        {sentReply.reply}
      </div>
    </section>
  )
}
