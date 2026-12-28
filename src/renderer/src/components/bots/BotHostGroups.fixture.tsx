import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots, stubServerBots } from '../../component-fixtures/fixture-bots'
import { setBotHostListing, publishBots } from '@/lib/bot-catalog-snapshot'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { mascotAvatar, type BotMascotId } from '../../../../shared/bot-avatar'
import type { Bot } from '../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PublicKnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { ConfirmationDialogProvider } from '../dismiss/confirmation/confirmation-dialog'
import { SidebarBotsSection } from './sidebar/SidebarBotsSection'
import { SidebarBotsSplit } from '../sidebar/SidebarBotsSplit'
import { SidebarContentViewport } from '../sidebar/SidebarContentViewport'

const M4: ExecutionHostId = 'runtime:m4'
const LINUX: ExecutionHostId = 'runtime:linux'

const HOST_OF = new Map<string, ExecutionHostId>()
const hostOf = (owner: Bot): ExecutionHostId => HOST_OF.get(owner.id) ?? 'local'

function bot(
  id: string,
  name: string,
  mascot: BotMascotId,
  hostId: ExecutionHostId,
  order: number
): Bot {
  HOST_OF.set(id, hostId)
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: mascotAvatar(mascot),
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order,
    createdAt: 1,
    updatedAt: 1
  }
}

const BOTS = [
  bot('release', 'Release manager', 'H1', 'local', 0),
  bot('disk', 'Disk Space', 'D1', 'local', 1),
  bot('triage', 'Issue triage bot', 'K2', M4, 2),
  bot('docs', 'Docs writer', 'H2', M4, 3),
  bot('builder', 'Builder bot 1', 'F1', LINUX, 4),
  bot('planner', 'Planning bot', 'B1', LINUX, 5)
]
const PURPOSES = {
  release: 'Cuts the weekly release and writes the changelog',
  disk: 'Checks free space on this computer',
  triage: 'Labels new issues and pulls in the right reviewers',
  docs: 'Keeps the docs in step with what shipped',
  builder: 'Builds and publishes the docs site',
  planner: 'Drafts the weekly plan from Linear and release notes'
}

function environment(id: string, name: string): PublicKnownRuntimeEnvironment {
  return {
    id,
    name,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [],
    preferredEndpointId: id
  }
}

function runtimeStatus(id: string) {
  return { status: createCompatibleRuntimeStatusResponse(id).result, checkedAt: 1 }
}

function setupBots(): void {
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: M4, state: 'live' },
      { hostId: LINUX, state: 'live' }
    ],
    updateNeeded: []
  })
  const here = BOTS.filter((owner) => hostOf(owner) === 'local')
  const onM4 = BOTS.filter((owner) => hostOf(owner) === M4)
  const onLinux = BOTS.filter((owner) => hostOf(owner) === LINUX)
  const answer = { threadReplies: false, webhooks: undefined }
  stubBots(here, PURPOSES)
  publishBots(onM4, answer, M4)
  publishBots(onLinux, answer, LINUX)
  stubServerBots({ m4: onM4, linux: onLinux }, {}, PURPOSES)
}

function scene(options: { width?: number; collapsed?: string[]; selectedHost?: ExecutionHostId }) {
  return defineFixture({
    width: options.width ?? 300,
    store: {
      sidebarBotsHeight: 1200,
      runtimeEnvironments: [environment('m4', 'Work Mac'), environment('linux', 'linux 1')],
      runtimeStatusByEnvironmentId: new Map([
        ['m4', runtimeStatus('m4')],
        ['linux', runtimeStatus('linux')]
      ]),
      folderWorkspaces: BOTS.map((owner) =>
        makeFolderWorkspace({
          id: owner.folderWorkspaceId,
          projectGroupId: 'bots',
          name: owner.name,
          folderPath: `/home/me/.orca/bots/${owner.folder}`,
          executionHostId: hostOf(owner)
        })
      ),
      ...(options.collapsed ? { collapsedGroups: new Set(options.collapsed) } : {}),
      ...(options.selectedHost ? { botsVisibleHostIds: [options.selectedHost] } : {})
    },
    setup: setupBots,
    render: () => (
      <ConfirmationDialogProvider>
        <div
          className="flex flex-col bg-worktree-sidebar text-worktree-sidebar-foreground"
          style={{ height: 520 }}
        >
          <SidebarContentViewport>
            <SidebarBotsSplit projectsCollapsed>
              <SidebarBotsSection onOpenBot={() => {}} />
            </SidebarBotsSplit>
          </SidebarContentViewport>
        </div>
      </ConfirmationDialogProvider>
    )
  })
}

/** Every host as a tinted card under its host tab: local, Work Mac and linux 1. */
export const allHosts = scene({})
/** Narrow sidebar: the tabs scroll sideways and card text truncates. */
export const narrow = scene({ width: 240 })
/** Work Mac folded: its card is a single tinted header keeping the count. */
export const collapsedHost = scene({ collapsed: ['bot-host:runtime:m4'] })
/** The Work Mac tab selected: only its host card stays, with its tab highlighted. */
export const selectedWorkMac = scene({ selectedHost: M4 })
/** Work Mac selected and folded: one single tinted card under the selected tab. */
export const selectedCollapsed = scene({
  selectedHost: M4,
  collapsed: ['bot-host:runtime:m4']
})
/** Wide sidebar: long host names and details have room. */
export const wide = scene({ width: 340 })
