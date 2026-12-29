import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PortalContainerContext } from '../../ui/portal-container-context'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import type {
  BotSyncHostsResult,
  BotSyncPushResult,
  BotSyncRequest
} from '../../../../../shared/computer-sync/bot-sync-protocol'
import { BotSyncDialog } from './BotSyncDialog'

const BOT = makeTestBot({ id: 'ivy', name: 'Ivy', folder: 'ivy', folderWorkspaceId: 'fw-ivy' })

const HOSTS: BotSyncHostsResult = {
  hosts: [
    {
      environmentId: 'studio-mac',
      name: 'Studio Mac',
      online: true,
      bots: [
        { id: 'ivy', name: 'Ivy', agent: 'claude', paused: false },
        { id: 'reviewer', name: 'Reviewer', agent: 'codex', paused: false }
      ]
    },
    { environmentId: 'home-pc', name: 'Home PC', online: false, bots: [] },
    { environmentId: 'laptop', name: 'Travel Laptop', online: true, bots: [] }
  ]
}

const RESULT = (dryRun: boolean): BotSyncPushResult => ({
  protocolVersion: 1,
  dryRun,
  target: { botId: 'ivy', botName: 'Ivy', created: false },
  stats: {
    sessions: { added: 3, skipped: 2 },
    messages: { added: 42, skipped: 18 },
    files: { added: 2, skipped: 3 },
    config: { added: 4, skipped: 6 },
    items: { added: 5, skipped: 1 }
  },
  conflicts: [
    'session:s-2 (kept existing)',
    'file:MEMORY.md (kept existing)',
    'file:memory/notes.md (kept existing)',
    'config:permissionMode (kept existing)',
    'item:#12 (kept existing)'
  ]
})

const loadHosts = async (): Promise<BotSyncHostsResult> => HOSTS
const preview = async (_request: BotSyncRequest): Promise<BotSyncPushResult> => RESULT(true)
const push = async (_request: BotSyncRequest): Promise<BotSyncPushResult> => RESULT(false)

function Stage({
  height = 880,
  children
}: {
  height?: number
  children: () => React.ReactNode
}): React.JSX.Element {
  const [box, setBox] = useState<HTMLElement | null>(null)
  return (
    <div
      ref={setBox}
      className="relative w-[584px] translate-x-0 overflow-hidden bg-background"
      style={{ height }}
    >
      {box ? (
        <PortalContainerContext.Provider value={box}>{children()}</PortalContainerContext.Provider>
      ) : null}
    </div>
  )
}

function DialogStage({ height }: { height?: number }): React.JSX.Element {
  return (
    <Stage height={height}>
      {() => (
        <BotSyncDialog
          bot={BOT}
          onClose={() => {}}
          loadHosts={loadHosts}
          preview={preview}
          push={push}
        />
      )}
    </Stage>
  )
}

const settle = (ms = 120): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function clickWhenReady(selector: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const button = document.querySelector<HTMLButtonElement>(selector)
    if (button && !button.disabled) {
      button.click()
      await settle()
      return
    }
    await settle(50)
  }
  throw new Error(`${selector} button was not ready.`)
}

export const setup = defineFixture({ width: 584, render: () => <DialogStage /> })

export const previewStep = defineFixture({
  width: 584,
  render: () => <DialogStage height={780} />,
  interact: async () => {
    await clickWhenReady('[data-bot-sync-preview]')
    await settle(200)
  }
})

export const resultStep = defineFixture({
  width: 584,
  render: () => <DialogStage height={720} />,
  interact: async () => {
    await clickWhenReady('[data-bot-sync-preview]')
    await settle(200)
    await clickWhenReady('[data-bot-sync-sync]')
    await settle(200)
  }
})
