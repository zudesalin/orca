// Window-only: the WeCom tab reaches the local listener through these channels, never directly.
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { SourceControlAiSettingsInput } from '../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { CommitMessageAgentEnvironmentResolvers } from '../text-generation/execution/commit-message-agent-environment'
import { createWecomDraftsAiService, type WecomDraftsAiService } from './wecom-drafts-ai-service'
import { createWecomDraftsService, type WecomDraftsService } from './wecom-drafts-service'
import { readWecomMainChatModelCatalogs } from './wecom-main-chat-models'

export type WecomDraftsHandlerOptions = {
  getSettings?: () => SourceControlAiSettingsInput
  commitMessageAgentEnv?: CommitMessageAgentEnvironmentResolvers
  runtime?: Pick<OrcaRuntimeService, 'structuredAgentModelCatalog'>
  service?: WecomDraftsService
  aiService?: WecomDraftsAiService
}

export function registerWecomDraftsHandlers(
  ipc: IpcHandleRegistrar = ipcMain,
  options: WecomDraftsHandlerOptions = {}
): void {
  const service = options.service ?? createWecomDraftsService()
  const aiService =
    options.aiService ??
    createWecomDraftsAiService({
      getSettings: options.getSettings ?? (() => ({})),
      getAgentEnvResolvers: () => options.commitMessageAgentEnv,
      getMainChatModelCatalogs: (agentIds) =>
        readWecomMainChatModelCatalogs(agentIds, options.runtime)
    })
  ipc.handle('wecomDrafts:list', () => service.listDrafts())
  ipc.handle('wecomDrafts:save', (_event, args: unknown) => service.saveDraft(args))
  ipc.handle('wecomDrafts:done', (_event, args: unknown) => service.markDraftDone(args))
  ipc.handle('wecomDrafts:send', (_event, args: unknown) => service.sendDraft(args))
  ipc.handle('wecomDrafts:image', (_event, args: unknown) => service.fetchImage(args))
  ipc.handle('wecomDrafts:aiCatalog', () => aiService.listCatalog())
  ipc.handle('wecomDrafts:suggest', (_event, args: unknown) => aiService.suggest(args))
}
