import { randomUUID } from 'node:crypto'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { Project } from '../../shared/project/project-types'
import type { ProjectGroup } from '../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'

export type TestSyncStore = {
  store: RuntimeStore
  botList: Bot[]
  settings: GlobalSettings
  settingsListeners: Set<(updates: Partial<GlobalSettings>) => void>
  stateWriteListeners: Set<() => void>
  projectList: Project[]
  projectGroups: ProjectGroup[]
  folderWorkspaces: FolderWorkspace[]
  worktreeMeta: Record<string, WorktreeMeta>
  profileDirectory: string
  emitStateWritten(): void
  setSettings(updates: Partial<GlobalSettings>): void
}

export function createTestSyncStore(profileDirectory: string): TestSyncStore {
  const botList: Bot[] = []
  const settings = {} as GlobalSettings
  const settingsListeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  const stateWriteListeners = new Set<() => void>()
  const projectList: Project[] = []
  const projectGroups: ProjectGroup[] = []
  const folderWorkspaces: FolderWorkspace[] = []
  const worktreeMeta: Record<string, WorktreeMeta> = {}

  const notifySettings = (updates: Partial<GlobalSettings>): void => {
    for (const listener of settingsListeners) {
      listener(updates)
    }
  }

  const store = {
    getBots: (): Bot[] => [...botList],
    saveBot: (...saved: Bot[]): void => {
      for (const bot of saved) {
        const index = botList.findIndex((entry) => entry.id === bot.id)
        if (index === -1) {
          botList.push(bot)
        } else {
          botList[index] = bot
        }
      }
    },
    removeBot: (bot: Pick<Bot, 'id' | 'hostId'>): boolean => {
      const index = botList.findIndex((entry) => entry.id === bot.id && entry.hostId === bot.hostId)
      if (index === -1) {
        return false
      }
      botList.splice(index, 1)
      return true
    },
    getSettings: (): GlobalSettings => settings,
    updateSettings: (
      updates: Partial<GlobalSettings>,
      options?: { notifyListeners?: boolean }
    ): GlobalSettings => {
      Object.assign(settings, updates)
      if (options?.notifyListeners !== false) {
        notifySettings(updates)
      }
      return settings
    },
    onSettingsChanged: (
      listener: (updates: Partial<GlobalSettings>, current: GlobalSettings) => void
    ): (() => void) => {
      const wrapped = (updates: Partial<GlobalSettings>) => listener(updates, settings)
      settingsListeners.add(wrapped)
      return () => settingsListeners.delete(wrapped)
    },
    onStateWritten: (listener: () => void): (() => void) => {
      stateWriteListeners.add(listener)
      return () => stateWriteListeners.delete(listener)
    },
    getProjects: (): Project[] => [...projectList],
    updateProject: (id: string, updates: Partial<Project>): Project | null => {
      const project = projectList.find((entry) => entry.id === id)
      if (!project) {
        return null
      }
      Object.assign(project, updates)
      return { ...project }
    },
    getProjectGroups: (): ProjectGroup[] => [...projectGroups],
    createProjectGroup: (input: {
      name: string
      parentPath?: string
      createdFrom?: string
    }): ProjectGroup => {
      const group = {
        id: randomUUID(),
        name: input.name,
        parentPath: input.parentPath ?? null,
        connectionId: null,
        createdFrom: input.createdFrom ?? 'manual',
        sortOrder: projectGroups.length
      } as unknown as ProjectGroup
      projectGroups.push(group)
      return group
    },
    getFolderWorkspaces: (): FolderWorkspace[] => [...folderWorkspaces],
    createFolderWorkspace: (input: {
      projectGroupId: string
      name?: string
      folderPath?: string | null
      createdWithAgent?: BotAgent
    }): FolderWorkspace => {
      const now = Date.now()
      const workspace = {
        id: randomUUID(),
        projectGroupId: input.projectGroupId,
        name: input.name ?? 'Bot',
        folderPath: input.folderPath ?? '',
        connectionId: null,
        linkedTask: null,
        comment: '',
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: now,
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
        ...(input.createdWithAgent ? { createdWithAgent: input.createdWithAgent } : {})
      } as unknown as FolderWorkspace
      folderWorkspaces.push(workspace)
      return workspace
    },
    getAllWorktreeMeta: (): Record<string, WorktreeMeta> => worktreeMeta,
    setWorktreeMeta: (
      target: { id: string; hostId: string },
      meta: Partial<WorktreeMeta>
    ): WorktreeMeta => {
      const existing = worktreeMeta[target.id]
      const next = {
        ...(existing ?? {
          displayName: '',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }),
        ...meta
      } as WorktreeMeta
      worktreeMeta[target.id] = next
      return next
    },
    getProfileStorageDirectory: (): string => profileDirectory
  } as unknown as RuntimeStore

  return {
    store,
    botList,
    settings,
    settingsListeners,
    stateWriteListeners,
    projectList,
    projectGroups,
    folderWorkspaces,
    worktreeMeta,
    profileDirectory,
    emitStateWritten: () => {
      for (const listener of stateWriteListeners) {
        listener()
      }
    },
    setSettings: (updates: Partial<GlobalSettings>) => {
      Object.assign(settings, updates)
      notifySettings(updates)
    }
  }
}

export function makeTestBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Orca',
    hostId: 'local',
    folder: 'orca-bot',
    folderWorkspaceId: '22222222-2222-4222-8222-222222222222',
    agent: 'claude',
    avatar: 'mascot:L1',
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: '33333333-3333-4333-8333-333333333333',
    itemsSeen: 9,
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides
  }
}
