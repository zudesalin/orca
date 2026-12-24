import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { attributeBotWorkerWorkspaces, hintedBotWorkerHome } from './bot-worker-attribution'
import { _resetBotWorkerHomeHintsForTests, setBotWorkerHomeHints } from './bot-worker-home-hints'

type CatalogBot = { id: string; hostId: 'local'; folderWorkspaceId: string }

const catalog = vi.hoisted((): { bots: CatalogBot[]; groups: CatalogBot[] } => ({
  bots: [],
  groups: []
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({ readBots: () => catalog.bots }))
vi.mock('@/lib/bot-group-catalog-snapshot', () => ({ readBotGroups: () => catalog.groups }))

const MODELS_HOME = makeFolderWorkspace({
  id: 'models-ws',
  folderPath: '/bots/models',
  name: 'Models'
})
const ORCA_HOME = makeFolderWorkspace({ id: 'orca-ws', folderPath: '/bots/orca', name: 'Orca' })
const ORCA_KEY = folderWorkspaceKey(ORCA_HOME.id)
const MAIN = makeWorktree({
  id: 'repo-1::/tmp/main',
  repoId: 'repo-1',
  path: '/tmp/main',
  displayName: 'main'
})

function attribution(hints: { workspaceKey: string; homeKey: string; homeHostId: 'local' }[]) {
  return attributeBotWorkerWorkspaces(
    MODELS_HOME,
    { childWorktrees: [MAIN], lineageChildrenByParentIdentity: new Map() },
    hints,
    [MODELS_HOME, ORCA_HOME],
    [MAIN]
  )
}

afterEach(() => {
  catalog.bots = []
  catalog.groups = []
  _resetBotWorkerHomeHintsForTests()
})

describe('attributeBotWorkerWorkspaces', () => {
  it("drops another bot's active worker from this Home and lists it under the Dispatch starter", () => {
    catalog.bots = [
      { id: 'models', hostId: 'local', folderWorkspaceId: MODELS_HOME.id },
      { id: 'orca', hostId: 'local', folderWorkspaceId: ORCA_HOME.id }
    ]
    expect(attribution([]).childWorktrees.map((row) => row.id)).toEqual([MAIN.id])
    expect(
      attribution([{ workspaceKey: MAIN.id, homeKey: ORCA_KEY, homeHostId: 'local' }])
        .childWorktrees
    ).toEqual([])

    const forOrca = attributeBotWorkerWorkspaces(
      ORCA_HOME,
      { childWorktrees: [], lineageChildrenByParentIdentity: new Map() },
      [{ workspaceKey: MAIN.id, homeKey: ORCA_KEY, homeHostId: 'local' }],
      [MODELS_HOME, ORCA_HOME],
      [MAIN]
    )
    expect(forOrca.childWorktrees.map((row) => row.id)).toEqual([MAIN.id])
  })

  it('ignores hints for folders that are not a bot Home', () => {
    catalog.bots = [
      { id: 'models', hostId: 'local', folderWorkspaceId: MODELS_HOME.id },
      { id: 'orca', hostId: 'local', folderWorkspaceId: ORCA_HOME.id }
    ]
    const plain = makeFolderWorkspace({ id: 'plain', folderPath: '/tmp/plain', name: 'Plain' })
    expect(
      attribution([
        { workspaceKey: MAIN.id, homeKey: folderWorkspaceKey(plain.id), homeHostId: 'local' }
      ]).childWorktrees.map((row) => row.id)
    ).toEqual([MAIN.id])
  })
})

describe('hintedBotWorkerHome', () => {
  it('resolves a bot Home only while the hint names a bot or group Home folder', () => {
    catalog.bots = [{ id: 'orca', hostId: 'local', folderWorkspaceId: ORCA_HOME.id }]
    setBotWorkerHomeHints('local', { [MAIN.id]: ORCA_KEY })
    expect(
      hintedBotWorkerHome(
        [MODELS_HOME, ORCA_HOME],
        [{ workspaceKey: MAIN.id, homeKey: ORCA_KEY, homeHostId: 'local' }],
        MAIN.id,
        'local'
      )?.id
    ).toBe(ORCA_HOME.id)
    expect(hintedBotWorkerHome([MODELS_HOME, ORCA_HOME], [], MAIN.id, 'local')).toBeUndefined()
  })
})
