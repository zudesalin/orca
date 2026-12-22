import type {
  WecomDraftAiCatalog,
  WecomDraftAiSuggestArgs,
  WecomDraftAiSuggestion,
  WecomDraftIdArgs,
  WecomDraftList,
  WecomDraftSendArgs,
  WecomDraftTextArgs,
  WecomDraftsResult,
  WecomImageArgs
} from '../../../shared/wecom/wecom-drafts-contract'

/** Window-only; see main/wecom/wecom-drafts-ipc.ts. */
export type WecomDraftsApi = {
  list: () => Promise<WecomDraftsResult<WecomDraftList>>
  save: (args: WecomDraftTextArgs) => Promise<WecomDraftsResult<null>>
  done: (args: WecomDraftIdArgs) => Promise<WecomDraftsResult<null>>
  /** Sends the given text and optional images to WeCom for real; can take as long as the service's send timeout. */
  send: (args: WecomDraftSendArgs) => Promise<WecomDraftsResult<null>>
  /** A received image as a data URL. */
  image: (args: WecomImageArgs) => Promise<WecomDraftsResult<string>>
  /** Agents and models from Orca's catalog that can generate reply suggestions. */
  aiCatalog: () => Promise<WecomDraftsResult<WecomDraftAiCatalog>>
  /** Generates one reply suggestion with the selected agent/model and preset. */
  suggest: (args: WecomDraftAiSuggestArgs) => Promise<WecomDraftsResult<WecomDraftAiSuggestion>>
}
