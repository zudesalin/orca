// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../../shared/bots/core/bot.test-fixture'
import { makeFolderWorkspace } from '../../../../store/folder-workspaces/folder-workspace.test-fixture'

const mocks = vi.hoisted(() => ({ offline: false, shared: false }))

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))
vi.mock('@/components/ui/context-menu', () => ({
  ContextMenuContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({
    children,
    disabled,
    onSelect,
    variant: _variant,
    ...rest
  }: {
    children?: React.ReactNode
    disabled?: boolean
    onSelect?: () => void
    variant?: string
    [key: string]: unknown
  }) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (!disabled) {
          onSelect?.()
        }
      }}
      {...rest}
    >
      {children}
    </button>
  ),
  ContextMenuSeparator: () => <hr />
}))
vi.mock('../../folders/BotFolderMenu', () => ({ MoveToBotFolder: () => null }))
vi.mock('./BotRowWindowMenuItems', () => ({ BotRowWindowMenuItems: () => null }))
vi.mock('../../core/use-delete-bot', () => ({ useDeleteBot: () => vi.fn() }))
vi.mock('../../groups/use-bot-group-delete', () => ({ useBotGroupDelete: () => vi.fn() }))
vi.mock('@/lib/bot-host-views', () => ({ useBotHostOffline: () => mocks.offline }))
vi.mock('@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog', () => ({
  useSharedBotHostOf: () => (mocks.shared ? { id: 'shared' } : null)
}))
vi.mock('@/store/use-app-store-keys', () => ({
  useAppStoreKey: (_key: string, selector: (state: Record<string, unknown>) => unknown): unknown =>
    selector({})
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    setWorkspaceUnreadByUser: vi.fn(),
    toggleWorktreeNotificationsMuted: vi.fn()
  }
}))
vi.mock('@/lib/bots/settings/bot-settings-open', () => ({ openBotSettings: vi.fn() }))
vi.mock('@/lib/bot-catalog', () => ({ updateBot: vi.fn(async () => undefined) }))
vi.mock('@/lib/workspace/ownership/window-ownership-index', () => ({
  useWindowOwnershipIndex: () => ({}),
  getSidebarWorkspaceMarkerWindowKey: () => null
}))
vi.mock('@/lib/clipboard/copy-path-text', () => ({ copyPathText: vi.fn() }))

import { BotRowContextMenuBody } from './BotRowContextMenu'

const home = makeFolderWorkspace({ id: 'home-1', folderPath: '/bots/reviewer' })
const localBot = makeTestBot({ id: 'bot-1', name: 'Reviewer' })

beforeEach(() => {
  mocks.offline = false
  mocks.shared = false
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderMenu(
  bot = localBot,
  onSync: () => void = vi.fn(),
  onShare: () => void = vi.fn()
): { onSync: () => void; onShare: () => void } {
  render(
    <BotRowContextMenuBody
      bot={bot}
      home={home}
      windowKey={null}
      onRename={vi.fn()}
      onShare={onShare}
      onSync={onSync}
    />
  )
  return { onSync, onShare }
}

it('shows Sync to… for a local bot and invokes the sync handler', () => {
  const onSync = vi.fn()
  const { onSync: passed } = renderMenu(localBot, onSync)
  const sync = screen.getByRole('button', { name: 'Sync to…' })
  expect(sync.hasAttribute('disabled')).toBe(false)
  fireEvent.click(sync)
  expect(passed).toHaveBeenCalledTimes(1)
})

it('disables Sync to… when the host is offline', () => {
  mocks.offline = true
  renderMenu()
  expect((screen.getByRole('button', { name: 'Sync to…' }) as HTMLButtonElement).disabled).toBe(
    true
  )
})

it('hides Sync to… for remote bots', () => {
  const remoteBot = {
    ...makeTestBot({ id: 'bot-r', name: 'Remote' }),
    hostId: 'runtime:host-remote'
  } as unknown as Bot
  renderMenu(remoteBot)
  expect(screen.queryByRole('button', { name: 'Sync to…' })).toBeNull()
})

it('hides bot actions for shared host bots', () => {
  mocks.shared = true
  renderMenu()
  expect(screen.queryByRole('button', { name: 'Sync to…' })).toBeNull()
})
