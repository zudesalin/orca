// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type {
  BotSyncHostsResult,
  BotSyncPushResult,
  BotSyncRequest,
  BotSyncTargetDirInfo
} from '../../../../../shared/computer-sync/bot-sync-protocol'

vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (key: string, fallback: string, options?: Record<string, unknown>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options?.[name] ?? key))
}))
vi.mock('../avatars/BotAvatar', () => ({
  BotAvatar: () => null,
  CarriedBotAvatar: () => null
}))

import { BotSyncDialog } from './BotSyncDialog'

const hosts: BotSyncHostsResult = {
  hosts: [
    {
      environmentId: 'host-a',
      name: 'Office PC',
      online: true,
      bots: [
        { id: 'bot-1', name: 'Reviewer', agent: 'codex', paused: false },
        { id: 'bot-2', name: 'Builder', agent: 'claude', paused: false }
      ]
    },
    { environmentId: 'host-b', name: 'Home PC', online: false, bots: [] }
  ]
}

const result = (dryRun: boolean, created = false): BotSyncPushResult => ({
  protocolVersion: 1,
  dryRun,
  target: { botId: 'bot-1', botName: 'Reviewer', created },
  stats: {
    sessions: { added: 1, skipped: 0 },
    messages: { added: 3, skipped: 2 },
    files: { added: 1, skipped: 1 },
    config: { added: 2, skipped: 1 },
    items: { added: 0, skipped: 0 },
    projects: { added: 0, skipped: 0 },
    workspaces: { added: 0, skipped: 0 },
    projectDirs: { added: 0, skipped: 0 },
    projectFiles: { added: 0, skipped: 0 },
    projectBytes: { added: 0, skipped: 0 }
  },
  conflicts: ['file:MEMORY.md (kept existing)']
})

const targetInfo: BotSyncTargetDirInfo = {
  defaultDir: '/target/workspaces',
  rememberedDir: null
}
const loadTargetInfo = vi.fn(async () => targetInfo)

const source = makeTestBot({ id: 'bot-1', name: 'Reviewer' })

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  loadTargetInfo.mockClear()
  loadTargetInfo.mockResolvedValue(targetInfo)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('BotSyncDialog', () => {
  it('previews and pushes to the same-id bot with append-only scopes', async () => {
    const loadHosts = vi.fn(async () => hosts)
    const preview = vi.fn(async (_request: BotSyncRequest) => result(true))
    const push = vi.fn(async (_request: BotSyncRequest) => result(false))
    const onClose = vi.fn()
    render(
      <BotSyncDialog
        bot={source}
        onClose={onClose}
        loadHosts={loadHosts}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={push}
      />
    )

    await screen.findByText('Office PC')
    expect(screen.getByText('Online')).toBeTruthy()
    expect(screen.getByText('Offline')).toBeTruthy()
    expect(screen.getByText('Writes to Office PC › Reviewer (bot-1)')).toBeTruthy()
    const targetDirInput = screen.getByLabelText('Target folder') as HTMLInputElement
    await waitFor(() => expect(targetDirInput.value).toBe('/target/workspaces'))
    expect(loadTargetInfo).toHaveBeenCalledWith('host-a')
    expect(screen.getByText('Default folder: /target/workspaces')).toBeTruthy()
    expect(
      screen.getByText(
        'Append-only: existing sessions, messages, files, settings, and items on the target computer are never overwritten or deleted.'
      )
    ).toBeTruthy()

    const conversations = screen.getByRole('checkbox', { name: /^Conversations/ })
    const botConfig = screen.getByRole('checkbox', { name: /^Bot settings and memory/ })
    const projects = screen.getByRole('checkbox', { name: /^Projects and workspaces/ })
    const items = screen.getByRole('checkbox', { name: /^Items/ })
    expect(conversations.getAttribute('aria-checked')).toBe('true')
    expect(botConfig.getAttribute('aria-checked')).toBe('true')
    expect(projects.getAttribute('aria-checked')).toBe('true')
    expect(items.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0]?.[0]).toEqual({
      sourceBotId: 'bot-1',
      environmentId: 'host-a',
      targetBotId: 'bot-1',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: true },
      targetDir: '/target/workspaces'
    })

    await screen.findByText('Review sync')
    expect(screen.getByText('7 to add · 4 skipped')).toBeTruthy()
    expect(screen.getByText('file:MEMORY.md (kept existing)')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    expect(push.mock.calls[0]?.[0]).toEqual({
      sourceBotId: 'bot-1',
      environmentId: 'host-a',
      targetBotId: 'bot-1',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: true },
      targetDir: '/target/workspaces'
    })

    await screen.findByText('Sync complete')
    expect(screen.getByText('7 to add · 4 skipped')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Done' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('lets another bot on the target host be picked and reports its id', async () => {
    const preview = vi.fn(async (_request: BotSyncRequest) => result(true))
    render(
      <BotSyncDialog
        bot={source}
        onClose={vi.fn()}
        loadHosts={vi.fn(async () => hosts)}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={vi.fn()}
      />
    )

    await screen.findByText('Office PC')
    fireEvent.click(screen.getByText('Builder'))
    await screen.findByText('Writes to Office PC › Builder (bot-2)')

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0]?.[0]).toMatchObject({
      targetBotId: 'bot-2',
      createIfMissing: false
    })
  })

  it('offers creating the bot when the target host lacks the same id', async () => {
    const preview = vi.fn(async (_request: BotSyncRequest) => result(true, true))
    render(
      <BotSyncDialog
        bot={source}
        onClose={vi.fn()}
        loadHosts={vi.fn(async () => ({
          hosts: [
            {
              environmentId: 'host-c',
              name: 'Studio Mac',
              online: true,
              bots: [{ id: 'bot-9', name: 'Other', agent: 'claude', paused: false }]
            }
          ]
        }))}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={vi.fn()}
      />
    )

    await screen.findByText('Studio Mac')
    expect(screen.getByText('Create new bot “Reviewer”')).toBeTruthy()
    expect(screen.getByText('Creates Reviewer (bot-1) on Studio Mac')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0]?.[0]).toMatchObject({
      targetBotId: 'bot-1',
      createIfMissing: true
    })
  })

  it('rejects non-local source bots without offering a sync', async () => {
    const loadHosts = vi.fn(async () => hosts)
    render(
      <BotSyncDialog
        bot={
          {
            ...makeTestBot({ id: 'bot-1', name: 'Reviewer' }),
            hostId: 'runtime:host-remote'
          } as unknown as Bot
        }
        onClose={vi.fn()}
        loadHosts={loadHosts}
        loadTargetInfo={loadTargetInfo}
        preview={vi.fn()}
        push={vi.fn()}
      />
    )

    await screen.findByText('Only bots on this computer can be synced.')
    expect(screen.queryByRole('button', { name: 'Preview' })).toBeNull()
    expect(loadHosts).not.toHaveBeenCalled()
  })

  it('shows an offline error when the target host cannot be reached', async () => {
    const preview = vi.fn(async () => {
      throw Object.assign(new Error('offline'), { code: 'bot_sync_target_offline' })
    })
    render(
      <BotSyncDialog
        bot={source}
        onClose={vi.fn()}
        loadHosts={vi.fn(async () => hosts)}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={vi.fn()}
      />
    )

    await screen.findByText('Office PC')
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await screen.findByText(
      'The target computer is offline or unreachable. Check its pairing and connection, then try again.'
    )
  })

  it('prefills a remembered target folder and shows project stats and the target folder', async () => {
    loadTargetInfo.mockResolvedValue({
      defaultDir: '/target/default',
      rememberedDir: '/target/remembered'
    })
    const projectResult: BotSyncPushResult = {
      ...result(false),
      stats: {
        ...result(false).stats,
        sessions: { added: 0, skipped: 0 },
        messages: { added: 0, skipped: 0 },
        files: { added: 0, skipped: 0 },
        config: { added: 0, skipped: 0 },
        items: { added: 0, skipped: 0 },
        projects: { added: 1, skipped: 0 },
        workspaces: { added: 1, skipped: 0 },
        projectDirs: { added: 0, skipped: 0 },
        projectFiles: { added: 3, skipped: 2 },
        projectBytes: { added: 4_500_000, skipped: 800_000 }
      },
      projectRoot: '/target/custom',
      conflicts: ['project:Repo (kept existing)']
    }
    const preview = vi.fn(async (_request: BotSyncRequest) => projectResult)
    const push = vi.fn(async (_request: BotSyncRequest) => projectResult)
    render(
      <BotSyncDialog
        bot={source}
        onClose={vi.fn()}
        loadHosts={vi.fn(async () => hosts)}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={push}
      />
    )

    await screen.findByText('Office PC')
    const input = screen.getByLabelText('Target folder') as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('/target/remembered'))
    expect(
      screen.getByText('Using the folder you chose last time. You can change it before syncing.')
    ).toBeTruthy()
    fireEvent.change(input, { target: { value: '/target/custom' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0]?.[0]).toMatchObject({
      targetDir: '/target/custom',
      scopes: { projects: true }
    })

    await screen.findByText('Review sync')
    expect(screen.getByText('5 to add · 2 skipped')).toBeTruthy()
    expect(screen.getByText('Projects')).toBeTruthy()
    expect(screen.getByText('Workspaces')).toBeTruthy()
    expect(screen.getByText('Folders')).toBeTruthy()
    expect(screen.getByText('Project files')).toBeTruthy()
    expect(screen.getByText('Project size')).toBeTruthy()
    expect(screen.getByText('4.3 MB')).toBeTruthy()
    expect(screen.getByText('781 KB')).toBeTruthy()
    expect(screen.getByText('Target folder: /target/custom')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }))
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1))
    await screen.findByText('Sync complete')
    expect(screen.getByText('Target folder: /target/custom')).toBeTruthy()
  })

  it('hides the target folder and omits it when project sync is turned off', async () => {
    const preview = vi.fn(async (_request: BotSyncRequest) => result(true))
    render(
      <BotSyncDialog
        bot={source}
        onClose={vi.fn()}
        loadHosts={vi.fn(async () => hosts)}
        loadTargetInfo={loadTargetInfo}
        preview={preview}
        push={vi.fn()}
      />
    )

    await screen.findByText('Office PC')
    const input = screen.getByLabelText('Target folder') as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('/target/workspaces'))
    fireEvent.click(screen.getByRole('checkbox', { name: /^Projects and workspaces/ }))
    expect(screen.queryByLabelText('Target folder')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }))
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(1))
    expect(preview.mock.calls[0]?.[0]).toEqual({
      sourceBotId: 'bot-1',
      environmentId: 'host-a',
      targetBotId: 'bot-1',
      createIfMissing: false,
      scopes: { conversations: true, botConfig: true, items: false, projects: false }
    })
  })
})
