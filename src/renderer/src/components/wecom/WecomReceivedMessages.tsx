import type { WecomDraftMessage } from '../../../../shared/wecom/wecom-drafts-contract'
import { formatWecomMessageTime } from './wecom-conversations'

/** The other person's messages: one bubble each, under its own time. */
export function WecomReceivedMessages({
  messages
}: {
  messages: readonly WecomDraftMessage[]
}): React.JSX.Element {
  return (
    <>
      {messages.map((message, messageIndex) => (
        // The list only ever grows at its end, so the position is a stable key.
        <div key={messageIndex} className="flex flex-col gap-2">
          <div className="text-center text-2xs text-muted-foreground">
            {formatWecomMessageTime(message.receivedAt)}
          </div>
          <div className="max-w-[92%] self-start rounded-lg rounded-tl-sm bg-muted px-2.5 py-2 text-xs break-words whitespace-pre-wrap">
            {message.text}
          </div>
        </div>
      ))}
    </>
  )
}
