import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import {
  detectMissingLocalPaths,
  findMissingLocalPathsFromState,
  relocateBackupMissingPath,
  validateRelocatableDirectory
} from './backup-restore-path-relocation'
import { addLocalRepoFromPath } from '../ipc/repos/local-repo-registration'
import { Store } from '../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'

it('detects missing local workspace and project paths while skipping remote rows', () => {
  const entries = findMissingLocalPathsFromState(
    {
      folderWorkspaces: [
        { id: 'local-missing', name: 'payments-api', folderPath: '/old/machine/payments-api' },
        { id: 'local-present', name: 'docs', folderPath: '/this/machine/docs' },
        { id: 'remote-ssh', name: 'remote', folderPath: '/srv/app', connectionId: 'ssh-1' },
        {
          id: 'remote-host',
          name: 'runtime',
          folderPath: '/srv/runtime',
          executionHostId: 'runtime:abc'
        }
      ],
      projectHostSetups: [
        {
          id: 'setup-missing',
          hostId: 'local',
          path: '/old/machine/design-system',
          displayName: 'design-system',
          kind: 'git'
        },
        { id: 'setup-present', hostId: 'local', path: '/this/machine/design-system' },
        { id: 'setup-ssh', hostId: 'ssh:box', path: '/remote/project' }
      ]
    },
    { isDirectory: (path) => path.startsWith('/this/machine/') }
  )

  expect(entries).toEqual([
    {
      kind: 'folderWorkspace',
      id: 'local-missing',
      name: 'payments-api',
      path: '/old/machine/payments-api'
    },
    {
      kind: 'projectHostSetup',
      id: 'setup-missing',
      hostId: 'local',
      name: 'design-system',
      path: '/old/machine/design-system',
      targetKind: 'git'
    }
  ])
})

it('reads missing paths from a profile legacy state file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-missing-paths-'))
  try {
    const profileDirectory = join(directory, 'profiles', 'local-default')
    await mkdir(profileDirectory, { recursive: true })
    const presentPath = join(directory, 'present-workspace')
    await mkdir(presentPath)
    const missingPath = join(directory, 'missing-workspace')
    await writeFile(
      join(profileDirectory, 'orca-data.json'),
      JSON.stringify({
        folderWorkspaces: [
          { id: 'present', name: 'Present', folderPath: presentPath },
          { id: 'missing', name: 'Missing', folderPath: missingPath }
        ],
        projectHostSetups: [
          { id: 'project', hostId: 'local', displayName: 'Project', path: missingPath }
        ]
      }),
      'utf-8'
    )

    expect(detectMissingLocalPaths({ userDataPath: directory })).toEqual([
      {
        kind: 'folderWorkspace',
        id: 'missing',
        name: 'Missing',
        path: missingPath
      },
      {
        kind: 'projectHostSetup',
        id: 'project',
        hostId: 'local',
        name: 'Project',
        path: missingPath
      }
    ])
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('relocates a folder workspace only to an existing local directory', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-relocate-workspace-'))
  try {
    const newPath = join(directory, 'workspace')
    await mkdir(newPath)
    const workspaceUpdates: unknown[] = []
    const runtime = {
      updateFolderWorkspace: async (id: string, updates: { folderPath: string }) => {
        workspaceUpdates.push({ id, updates })
        return { id, folderPath: updates.folderPath }
      },
      updateProjectHostSetup: async () => ({})
    }

    await expect(
      relocateBackupMissingPath(runtime, {
        kind: 'folderWorkspace',
        id: 'ws-1',
        path: join(directory, 'missing')
      })
    ).rejects.toThrow('The selected folder does not exist or is not a directory.')
    expect(workspaceUpdates).toEqual([])

    await expect(
      relocateBackupMissingPath(runtime, {
        kind: 'folderWorkspace',
        id: 'ws-1',
        path: newPath
      })
    ).resolves.toEqual({ kind: 'folderWorkspace', id: 'ws-1', path: newPath })
    expect(workspaceUpdates).toEqual([{ id: 'ws-1', updates: { folderPath: newPath } }])
    expect(validateRelocatableDirectory(newPath)).toBe(newPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('relocates a repo-backed project path and persists it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-relocate-repo-'))
  try {
    const originalPath = join(directory, 'original')
    const movedPath = join(directory, 'moved')
    await mkdir(originalPath)
    await mkdir(movedPath)
    const dataFile = join(directory, 'profile', 'data.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const runtime = new OrcaRuntimeService(store)
    const added = await addLocalRepoFromPath(store, originalPath, 'folder')
    if ('error' in added) {
      throw new Error(added.error)
    }
    const setupId = added.repo.id
    expect(store.getRepo(setupId)?.path).toBe(originalPath)

    await runtime.updateProjectHostSetup({
      setupId,
      hostId: 'local',
      updates: { path: movedPath }
    })

    expect(store.getRepo(setupId)?.path).toBe(movedPath)
    expect(store.getProjectHostSetups().find((setup) => setup.id === setupId)?.path).toBe(movedPath)
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const reloaded = createSqliteTestStore(Store, { dataFile })
    expect(reloaded.getRepo(setupId)?.path).toBe(movedPath)
    expect(reloaded.getProjectHostSetups().find((setup) => setup.id === setupId)?.path).toBe(
      movedPath
    )
  } finally {
    await closeTestStores()
    await rm(directory, { recursive: true, force: true })
  }
})
