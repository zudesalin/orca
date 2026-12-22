import { ipcRenderer } from 'electron'
import type { PreloadApi } from '../../api-types'

export const wecomDraftsApi = {
  list: () => ipcRenderer.invoke('wecomDrafts:list'),
  save: (args) => ipcRenderer.invoke('wecomDrafts:save', args),
  done: (args) => ipcRenderer.invoke('wecomDrafts:done', args),
  send: (args) => ipcRenderer.invoke('wecomDrafts:send', args),
  image: (args) => ipcRenderer.invoke('wecomDrafts:image', args),
  aiCatalog: () => ipcRenderer.invoke('wecomDrafts:aiCatalog'),
  suggest: (args) => ipcRenderer.invoke('wecomDrafts:suggest', args)
} satisfies PreloadApi['wecomDrafts']
