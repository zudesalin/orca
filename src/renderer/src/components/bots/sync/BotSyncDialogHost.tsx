import type { Bot } from '../../../../../shared/bot-types'
import { BotSyncDialog } from './BotSyncDialog'

export function BotSyncDialogHost({
  bot,
  onClose
}: {
  bot: Bot
  onClose: () => void
}): React.JSX.Element {
  return <BotSyncDialog bot={bot} onClose={onClose} />
}
