import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'

const mocks = vi.hoisted(() => ({
  state: {
    folderWorkspaces: [] as FolderWorkspace[],
    projectGroups: [],
    setWorkspaceUnreadByUser:
      vi.fn<(worktreeId: string, isUnread: boolean, hostId?: string) => void>()
  }
}))

vi.mock('@/store', () => ({
  useAppStore: { getState: () => mocks.state }
}))

import { markBotHomeRead } from './bot-read-marks'

function setFolder(folder: FolderWorkspace): void {
  mocks.state.folderWorkspaces = [folder]
}

beforeEach(() => {
  mocks.state.folderWorkspaces = []
  mocks.state.projectGroups = []
  mocks.state.setWorkspaceUnreadByUser = vi.fn((worktreeId, isUnread, hostId) => {
    if (!worktreeId.startsWith('folder:') || hostId === undefined) {
      return
    }
    mocks.state.folderWorkspaces = mocks.state.folderWorkspaces.map((workspace) =>
      workspace.id === worktreeId.slice('folder:'.length) ? { ...workspace, isUnread } : workspace
    )
  })
})

describe('markBotHomeRead', () => {
  it('clears a completed bot home once, then clears it again after the next completion', () => {
    setFolder(makeFolderWorkspace({ id: 'fw-docs', isUnread: true }))

    markBotHomeRead('fw-docs', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).toHaveBeenCalledExactlyOnceWith(
      'folder:fw-docs',
      false,
      'local'
    )
    expect(mocks.state.folderWorkspaces[0]?.isUnread).toBe(false)

    // Clicking again while read sends no redundant write.
    markBotHomeRead('fw-docs', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).toHaveBeenCalledTimes(1)

    // The next completed turn raises the flag again.
    setFolder({ ...mocks.state.folderWorkspaces[0]!, isUnread: true })
    markBotHomeRead('fw-docs', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).toHaveBeenCalledTimes(2)
    expect(mocks.state.folderWorkspaces[0]?.isUnread).toBe(false)
  })

  it('only clears the host row that is unread', () => {
    const remote = makeFolderWorkspace({
      id: 'fw-docs',
      isUnread: true,
      executionHostId: 'runtime:env-1'
    })
    setFolder(remote)

    markBotHomeRead('fw-docs', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).not.toHaveBeenCalled()

    markBotHomeRead('fw-docs', 'runtime:env-1')
    expect(mocks.state.setWorkspaceUnreadByUser).toHaveBeenCalledExactlyOnceWith(
      'folder:fw-docs',
      false,
      'runtime:env-1'
    )
  })

  it('ignores a home that is already read or missing from partial test stores', () => {
    setFolder(makeFolderWorkspace({ id: 'fw-docs', isUnread: false }))
    markBotHomeRead('fw-docs', 'local')
    markBotHomeRead('fw-missing', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).not.toHaveBeenCalled()

    // A partial store without the folder catalog neither throws nor writes.
    mocks.state.folderWorkspaces = undefined as unknown as FolderWorkspace[]
    markBotHomeRead('fw-docs', 'local')
    expect(mocks.state.setWorkspaceUnreadByUser).not.toHaveBeenCalled()
  })
})
