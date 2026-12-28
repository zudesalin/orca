import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { botsForWorkspaceHost } from './hand-to-bot-bots'

// Bots from other hosts use the hostId the record schema keeps open for future hosts.
const botOnHost = (hostId: string, overrides: Partial<Bot>): Bot =>
  makeTestBot({ ...overrides, hostId: hostId as unknown as Bot['hostId'] })

describe('botsForWorkspaceHost', () => {
  it('keeps local bots and bots on the workspace server, in sidebar order', () => {
    const local = botOnHost('local', { id: 'local-bot', createdAt: 2 })
    const onServer = botOnHost('runtime:env-1', { id: 'server-bot', createdAt: 1 })
    const onOtherServer = botOnHost('runtime:env-2', { id: 'other-bot', createdAt: 4 })
    const onSsh = botOnHost('ssh:box', { id: 'ssh-bot', createdAt: 3 })

    expect(
      botsForWorkspaceHost([onOtherServer, local, onSsh, onServer], 'runtime:env-1').map(
        (bot) => bot.id
      )
    ).toEqual(['local-bot', 'server-bot'])
  })

  it('lists only local bots for a workspace on this computer', () => {
    const local = botOnHost('local', { id: 'local-bot' })
    const onServer = botOnHost('runtime:env-1', { id: 'server-bot' })

    expect(botsForWorkspaceHost([onServer, local], 'local').map((bot) => bot.id)).toEqual([
      'local-bot'
    ])
  })
})
