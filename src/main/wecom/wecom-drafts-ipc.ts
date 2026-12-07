// Window-only: the WeCom tab reaches the local listener through these channels, never directly.
import { ipcMain } from 'electron'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { createWecomDraftsService, type WecomDraftsService } from './wecom-drafts-service'

export function registerWecomDraftsHandlers(
  ipc: IpcHandleRegistrar = ipcMain,
  service: WecomDraftsService = createWecomDraftsService()
): void {
  ipc.handle('wecomDrafts:list', () => service.listDrafts())
  ipc.handle('wecomDrafts:save', (_event, args: unknown) => service.saveDraft(args))
  ipc.handle('wecomDrafts:done', (_event, args: unknown) => service.markDraftDone(args))
  ipc.handle('wecomDrafts:send', (_event, args: unknown) => service.sendDraft(args))
  ipc.handle('wecomDrafts:image', (_event, args: unknown) => service.fetchImage(args))
}
