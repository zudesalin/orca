import type {
  WecomDraftIdArgs,
  WecomDraftList,
  WecomDraftTextArgs,
  WecomDraftsResult,
  WecomImageArgs
} from '../../../shared/wecom/wecom-drafts-contract'

/** Window-only; see main/wecom/wecom-drafts-ipc.ts. */
export type WecomDraftsApi = {
  list: () => Promise<WecomDraftsResult<WecomDraftList>>
  save: (args: WecomDraftTextArgs) => Promise<WecomDraftsResult<null>>
  done: (args: WecomDraftIdArgs) => Promise<WecomDraftsResult<null>>
  /** Sends the given text to WeCom for real; can take as long as the service's send timeout. */
  send: (args: WecomDraftTextArgs) => Promise<WecomDraftsResult<null>>
  /** A received image as a data URL. */
  image: (args: WecomImageArgs) => Promise<WecomDraftsResult<string>>
}
