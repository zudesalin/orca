import { randomUUID } from 'node:crypto'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { Bot, BotAgent } from '../../shared/bot-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type {
  Project,
  ProjectCreateArgs,
  ProjectHostSetup,
  ProjectUpdateArgs
} from '../../shared/project/project-types'
import {
  applyProjectRecordUpdates,
  buildStandaloneProjectRecord
} from '../persistence/tracking-repos/project-record-mutations'
import type { Repo } from '../../shared/repository/repo-types'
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
  projectHostSetups: ProjectHostSetup[]
  projectGroups: ProjectGroup[]
  folderWorkspaces: FolderWorkspace[]
  repoList: Repo[]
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
  const projectHostSetups: ProjectHostSetup[] = []
  const projectGroups: ProjectGroup[] = []
  const folderWorkspaces: FolderWorkspace[] = []
  const repoList: Repo[] = []
  const worktreeMeta: Record<string, WorktreeMeta> = {}

  const notifySettings = (updates: Partial<GlobalSettings>): void => {
    for (const listener of settingsListeners) {
      listener(updates)
    }
  }

  const updateProject = (id: string, updates: ProjectUpdateArgs['updates']): Project | null => {
    const project = projectList.find((entry) => entry.id === id)
    if (!project) {
      return null
    }
    applyProjectRecordUpdates(project, updates, () => undefined)
    return { ...project }
  }

  const createProject = (args: ProjectCreateArgs): Project => {
    const project = buildStandaloneProjectRecord(projectList, args)
    projectList.push(project)
    return { ...project }
  }

  const store = {
    parts: { projects: { createProject, updateProject } },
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
    updateProject,
    createProject,
    getProjectGroups: (): ProjectGroup[] => [...projectGroups],
    getProjectGroup: (id: string): ProjectGroup | undefined =>
      projectGroups.find((group) => group.id === id),
    createProjectGroup: (input: {
      name: string
      parentPath?: string | null
      connectionId?: string | null
      parentGroupId?: string | null
      createdFrom?: string
    }): ProjectGroup => {
      const now = Date.now()
      const group = {
        id: randomUUID(),
        name: input.name,
        parentPath: input.parentPath ?? null,
        connectionId: input.connectionId ?? null,
        parentGroupId: input.parentGroupId ?? null,
        createdFrom: input.createdFrom ?? 'manual',
        tabOrder: projectGroups.length,
        rootProjectOrder: projectGroups.length,
        isCollapsed: false,
        color: null,
        createdAt: now,
        updatedAt: now
      } as unknown as ProjectGroup
      projectGroups.push(group)
      return group
    },
    getRepos: (): Repo[] => [...repoList],
    getRepo: (id: string): Repo | undefined => repoList.find((repo) => repo.id === id),
    addRepo: (repo: Repo): void => {
      repoList.push(repo)
      const projectId = `repo:${repo.id}`
      const existing = projectList.find((project) => project.id === projectId)
      if (existing) {
        if (!existing.sourceRepoIds.includes(repo.id)) {
          existing.sourceRepoIds.push(repo.id)
        }
      } else {
        projectList.push({
          id: projectId,
          displayName: repo.displayName,
          badgeColor: repo.badgeColor,
          ...(repo.repoIcon !== undefined ? { repoIcon: repo.repoIcon } : {}),
          ...(repo.kind ? { kind: repo.kind } : {}),
          sourceRepoIds: [repo.id],
          createdAt: repo.addedAt,
          updatedAt: repo.addedAt
        })
      }
      if (!projectHostSetups.some((setup) => setup.repoId === repo.id)) {
        projectHostSetups.push({
          id: `${projectId}::local`,
          projectId,
          hostId: 'local',
          repoId: repo.id,
          path: repo.path,
          displayName: repo.displayName,
          ...(repo.kind ? { kind: repo.kind } : {}),
          setupState: 'ready',
          setupMethod: repo.projectHostSetupMethod ?? 'imported-existing-folder',
          createdAt: repo.addedAt,
          updatedAt: repo.addedAt
        })
      }
    },
    getProjectHostSetups: (): ProjectHostSetup[] => [...projectHostSetups],
    getFolderWorkspaces: (): FolderWorkspace[] => [...folderWorkspaces],
    getFolderWorkspace: (id: string): FolderWorkspace | undefined =>
      folderWorkspaces.find((workspace) => workspace.id === id),
    createFolderWorkspace: (input: {
      workspaceId?: string
      projectGroupId: string
      name?: string
      folderPath?: string | null
      createdWithAgent?: BotAgent
    }): FolderWorkspace => {
      const now = Date.now()
      const workspace = {
        id: input.workspaceId ?? randomUUID(),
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
    updateFolderWorkspace: (
      id: string,
      updates: Partial<FolderWorkspace>
    ): FolderWorkspace | null => {
      const workspace = folderWorkspaces.find((entry) => entry.id === id)
      if (!workspace) {
        return null
      }
      Object.assign(workspace, updates, { updatedAt: Date.now() })
      return { ...workspace }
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
    projectHostSetups,
    projectGroups,
    folderWorkspaces,
    repoList,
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
