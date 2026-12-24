// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { publishBots, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { stubBots, stubServerBots } from '@/component-fixtures/fixture-bots'
import type * as BotCatalogModule from '@/lib/bot-catalog'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { Bot } from '../../../../shared/bot-types'
import { hostGroupTone } from '../../../../shared/sidebar-list/hosts/host-group-tone'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { SidebarBotsSection } from './SidebarBotsSection'

const M4: ExecutionHostId = 'runtime:m4'
const LINUX: ExecutionHostId = 'runtime:linux'

const openBotWorkspace = vi.hoisted(() => vi.fn(async () => true))

vi.mock('@/lib/bot-catalog', async (importOriginal) => {
  const actual = await importOriginal<typeof BotCatalogModule>()
  return { ...actual, openBotWorkspace }
})

const uiSet = vi.fn(async (_patch: unknown) => undefined)

function makeBot(id: string, name: string, order: number): Bot {
  return makeTestBot({
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    chatSessionId: `chat-${id}`,
    sidebarOrder: order
  })
}

const LOCAL_BOTS = [makeBot('reviewer', 'Eng - Reviewer', 0), makeBot('triage', 'Triage bot', 1)]
const M4_BOTS = [makeBot('docs', 'Docs bot', 2)]
const LINUX_BOTS = [makeBot('builder', 'Builder bot', 3)]

function environment(id: string, name: string) {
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

function seedStore(overrides: Record<string, unknown> = {}): void {
  const allBots = [...LOCAL_BOTS, ...M4_BOTS, ...LINUX_BOTS]
  const hostOf = (owner: Bot): ExecutionHostId =>
    M4_BOTS.includes(owner) ? M4 : LINUX_BOTS.includes(owner) ? LINUX : 'local'
  useAppStore.setState({
    ...useAppStore.getInitialState(),
    settings: getDefaultSettings('/fixture'),
    runtimeEnvironments: [environment('m4', 'Work Mac'), environment('linux', 'linux 1')],
    runtimeStatusByEnvironmentId: new Map([
      ['m4', runtimeStatus('m4')],
      ['linux', runtimeStatus('linux')]
    ]),
    folderWorkspaces: allBots.map((owner) =>
      makeFolderWorkspace({
        id: owner.folderWorkspaceId,
        projectGroupId: 'bots',
        name: owner.name,
        folderPath: `/bots/${owner.folder}`,
        executionHostId: hostOf(owner)
      })
    ),
    ...overrides
  })
}

function installApi(): void {
  Reflect.set(window, 'api', {
    ui: { set: uiSet, writeClipboardText: () => {} },
    sharedBotHosts: {
      list: async () => ({ hosts: [], sharing: false }),
      onChanged: () => () => {}
    },
    runtime: {
      call: async () => ({ ok: true, result: {} }),
      subscribe: async () => ({ unsubscribe: () => {} })
    },
    runtimeEnvironments: {
      call: async () => ({ ok: false, error: { code: 'runtime_unavailable', message: 'offline' } })
    }
  })
}

async function setupMultiHost(storeOverrides: Record<string, unknown> = {}): Promise<void> {
  seedStore(storeOverrides)
  publishBotGroups([])
  setBotHostListing({
    hosts: [
      { hostId: 'local', state: 'live' },
      { hostId: M4, state: 'live' },
      { hostId: LINUX, state: 'live' }
    ],
    updateNeeded: []
  })
  stubBots(LOCAL_BOTS)
  const answer = { threadReplies: false, webhooks: undefined }
  publishBots(M4_BOTS, answer, M4)
  publishBots(LINUX_BOTS, answer, LINUX)
  stubServerBots({ m4: M4_BOTS, linux: LINUX_BOTS })
}

const onOpenBot = vi.fn()

function renderSidebar(): HTMLElement {
  const { container } = render(
    <ConfirmationDialogContext.Provider value={confirmFalse}>
      <TooltipProvider>
        <SidebarBotsSection onOpenBot={onOpenBot} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
  return container
}

function hostHeaders(frame: HTMLElement): HTMLElement[] {
  return [...frame.querySelectorAll<HTMLElement>('[data-bot-host-header]')]
}

function hostEntries(frame: HTMLElement, hostId: string): HTMLElement[] {
  return [...frame.querySelectorAll<HTMLElement>(`[data-bot-host-entry="${hostId}"]`)]
}

beforeEach(() => {
  openBotWorkspace.mockClear()
  onOpenBot.mockClear()
  uiSet.mockClear()
  installApi()
})

afterEach(() => {
  cleanup()
  publishBots([])
  publishBotGroups([])
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
  useAppStore.setState(useAppStore.getInitialState(), true)
  Reflect.deleteProperty(window, 'api')
  vi.restoreAllMocks()
})

const confirmFalse = async (): Promise<boolean> => false

describe('Bots sidebar host grouping', () => {
  it('groups bots by host with tinted headers, counts, card segments and stable tones', async () => {
    await setupMultiHost()
    const frame = renderSidebar()

    await waitFor(() => expect(hostHeaders(frame)).toHaveLength(3))
    expect(hostHeaders(frame).map((header) => header.dataset.botHostHeader)).toEqual([
      'local',
      M4,
      LINUX
    ])
    const [local, m4, linux] = hostHeaders(frame)
    expect(local!.dataset.hostTone).toBe('blue')
    expect(m4!.dataset.hostTone).toBe(hostGroupTone(M4))
    expect(linux!.dataset.hostTone).toBe(hostGroupTone(LINUX))
    expect(local!.querySelector('.host-tone-count')?.textContent).toBe('2')
    expect(m4!.querySelector('.host-tone-count')?.textContent).toBe('1')
    expect(m4!.textContent).toContain('Work Mac')
    expect(m4!.querySelector('[role=button]')?.getAttribute('aria-expanded')).toBe('true')

    expect(hostEntries(frame, 'local')).toHaveLength(2)
    expect(hostEntries(frame, M4)).toHaveLength(1)
    expect(hostEntries(frame, LINUX)).toHaveLength(1)
    expect(hostEntries(frame, 'local').map((row) => row.dataset.botHostCardPosition)).toEqual([
      'middle',
      'end'
    ])
    await waitFor(() => expect(frame.textContent).toContain('Eng - Reviewer'))
    expect(frame.textContent).toContain('Docs bot')
    expect(frame.textContent).toContain('Builder bot')
  })

  it('persists a collapsed host group and starts collapsed when the store already holds the key', async () => {
    await setupMultiHost()
    const frame = renderSidebar()
    await waitFor(() => expect(hostHeaders(frame)).toHaveLength(3))

    const localHeader = hostHeaders(frame).find(
      (header) => header.dataset.botHostHeader === 'local'
    )!
    await act(async () => {
      fireEvent.click(within(localHeader).getByRole('button'))
    })
    expect(useAppStore.getState().collapsedGroups.has('bot-host:local')).toBe(true)
    expect(hostEntries(frame, 'local')).toHaveLength(0)
    expect(hostEntries(frame, M4)).toHaveLength(1)
    const collapsedHeader = hostHeaders(frame).find(
      (header) => header.dataset.botHostHeader === 'local'
    )!
    expect(collapsedHeader).toBeTruthy()
    expect(collapsedHeader.dataset.botHostCollapsed).toBe('')
    expect(collapsedHeader.dataset.botHostCardPosition).toBe('single')
    expect(collapsedHeader.querySelector('.host-tone-count')?.textContent).toBe('2')
    expect(collapsedHeader.querySelector('[role=button]')?.getAttribute('aria-expanded')).toBe(
      'false'
    )

    cleanup()
    await setupMultiHost({ collapsedGroups: new Set(['bot-host:runtime:m4']) })
    const reopened = renderSidebar()
    await waitFor(() => expect(hostHeaders(reopened)).toHaveLength(3))
    expect(hostEntries(reopened, M4)).toHaveLength(0)
    const m4Header = hostHeaders(reopened).find((header) => header.dataset.botHostHeader === M4)!
    expect(m4Header.dataset.botHostCollapsed).toBe('')
    expect(hostEntries(reopened, 'local')).toHaveLength(2)
  })

  it('filters to one host from the host tabs, hides empty host groups, persists and restores All', async () => {
    await setupMultiHost()
    const frame = renderSidebar()
    await waitFor(() => expect(hostHeaders(frame)).toHaveLength(3))

    const tabs = within(frame).getAllByRole('tab')
    expect(tabs.map((tab) => tab.getAttribute('data-host-tab'))).toEqual([
      'all',
      'local',
      M4,
      LINUX
    ])
    expect(tabs[0]?.getAttribute('aria-selected')).toBe('true')

    await act(async () => {
      fireEvent.click(tabs.find((tab) => tab.dataset.hostTab === M4)!)
    })
    expect(useAppStore.getState().botsVisibleHostIds).toEqual([M4])
    expect(uiSet).toHaveBeenCalledWith({ botsVisibleHostIds: [M4] })
    expect(hostHeaders(frame).map((header) => header.dataset.botHostHeader)).toEqual([M4])
    expect(hostEntries(frame, 'local')).toHaveLength(0)
    expect(hostEntries(frame, LINUX)).toHaveLength(0)
    const selectedTab = within(frame)
      .getAllByRole('tab')
      .find((tab) => tab.dataset.hostTab === M4)!
    expect(selectedTab.getAttribute('aria-selected')).toBe('true')
    expect(selectedTab.dataset.selected).toBe('')
    expect(selectedTab.dataset.hostTone).toBe(hostGroupTone(M4))

    await act(async () => {
      fireEvent.click(
        within(frame)
          .getAllByRole('tab')
          .find((tab) => tab.dataset.hostTab === 'all')!
      )
    })
    expect(useAppStore.getState().botsVisibleHostIds).toBeNull()
    expect(hostHeaders(frame)).toHaveLength(3)
  })

  it('keeps opening a bot main chat from its grouped row', async () => {
    await setupMultiHost()
    const frame = renderSidebar()
    await waitFor(() => expect(frame.textContent).toContain('Eng - Reviewer'))

    const row = [...frame.querySelectorAll<HTMLElement>('[data-worktree-card-surface]')].find(
      (element) => element.textContent?.includes('Eng - Reviewer')
    )!
    await act(async () => {
      fireEvent.click(row)
    })
    await waitFor(() =>
      expect(openBotWorkspace).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'reviewer', hostId: 'local' }),
        expect.anything()
      )
    )
    expect(onOpenBot).toHaveBeenCalledOnce()
  })

  it('searches the active host filter without crashing and hides empty host groups', async () => {
    await setupMultiHost()
    const frame = renderSidebar()
    await waitFor(() => expect(hostHeaders(frame)).toHaveLength(3))

    await act(async () => {
      fireEvent.click(
        within(frame)
          .getAllByRole('tab')
          .find((tab) => tab.dataset.hostTab === M4)!
      )
    })
    expect(hostHeaders(frame)).toHaveLength(1)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Search bots' }))
    })
    const input = await screen.findByRole('searchbox', { name: 'Search bots' })
    await act(async () => {
      fireEvent.change(input, { target: { value: 'Docs' } })
    })
    await waitFor(() =>
      expect(document.querySelector('[data-bot-search-result="runtime:m4/docs"]')).not.toBeNull()
    )
    expect(document.querySelector('[data-bot-search-result="local/reviewer"]')).toBeNull()
    expect(frame.querySelector('[data-bot-sidebar-list-under-results]')).not.toBeNull()

    await act(async () => {
      fireEvent.change(input, { target: { value: 'Reviewer' } })
    })
    await waitFor(() =>
      expect(document.querySelector('[data-bot-search-result="runtime:m4/docs"]')).toBeNull()
    )
    expect(document.querySelector('[data-bot-search-result="local/reviewer"]')).toBeNull()
    expect(frame.querySelector('[data-bot-sidebar-list-under-results]')).not.toBeNull()
    expect(hostHeaders(frame)).toHaveLength(1)
  })
})
