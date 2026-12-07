import type { WecomDraftMessage } from '../../../../shared/wecom/wecom-drafts-contract'
import { formatWecomMessageTime } from './wecom-conversations'
import { WecomMessageImage } from './WecomMessageImage'

// WeCom's notification text for an image; the image itself replaces it once it is shown.
const IMAGE_PLACEHOLDER = '[图片]'

function messageCaption(message: WecomDraftMessage): string {
  const trimmedText = message.text.trim()
  return message.imageFileNames && trimmedText.startsWith(IMAGE_PLACEHOLDER)
    ? trimmedText.slice(IMAGE_PLACEHOLDER.length).trim()
    : message.text
}

/** The other person's messages: one bubble each, under its own time. */
export function WecomReceivedMessages({
  messages
}: {
  messages: readonly WecomDraftMessage[]
}): React.JSX.Element {
  return (
    <>
      {messages.map((message, messageIndex) => {
        const caption = messageCaption(message)
        return (
          // The list only ever grows at its end, so the position is a stable key.
          <div key={messageIndex} className="flex flex-col gap-2">
            <div className="text-center text-2xs text-muted-foreground">
              {formatWecomMessageTime(message.receivedAt)}
            </div>
            <div className="flex max-w-[92%] min-w-0 flex-col gap-1.5 self-start rounded-lg rounded-tl-sm bg-muted px-2.5 py-2 text-xs break-words whitespace-pre-wrap">
              {message.imageFileNames?.map((fileName) => (
                <WecomMessageImage key={fileName} fileName={fileName} />
              ))}
              {caption && <div>{caption}</div>}
            </div>
          </div>
        )
      })}
    </>
  )
}
