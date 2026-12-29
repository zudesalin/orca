import { defineFixture } from '../../component-fixtures/component-fixture'
import type {
  BackupMissingPathEntry,
  BackupMissingPathsResult
} from '../../../../shared/backup-restore/backup-restore-contract'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { MissingPathsDialogHost } from './MissingPathsDialogHost'

const entries: BackupMissingPathEntry[] = [
  {
    kind: 'folderWorkspace',
    id: 'ws-1',
    name: 'payments-api',
    path: '/home/alice/work/payments-api'
  },
  {
    kind: 'projectHostSetup',
    id: 'setup-2',
    hostId: 'local',
    name: 'design-system',
    path: 'C:\\Users\\alice\\projects\\design-system',
    targetKind: 'git'
  }
]

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor<T>(probe: () => T | null | undefined | false, label: string): Promise<T> {
  const started = Date.now()
  while (Date.now() - started < 3000) {
    const value = probe()
    if (value) {
      return value
    }
    await sleep(30)
  }
  throw new Error(`Fixture interaction timed out waiting for ${label}`)
}

function buttonWithText(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll('button')).find((button) =>
    button.textContent?.includes(text)
  )
}

function stubRuntime(options: {
  entries: BackupMissingPathEntry[]
  pickedPath?: string
  relocate?: (params: unknown) => unknown
  relaunch?: () => Promise<void>
}): () => void {
  return () => {
    const state = useAppStore.getState()
    const baseSettings = state.settings ?? getDefaultSettings('/home/fixture')
    useAppStore.setState({
      settings: { ...baseSettings, uiLanguage: 'en' }
    })
    let remaining = [...options.entries]
    const call = async (request: { method?: string; params?: unknown }) => {
      try {
        if (request.method === 'backupRestore.missingPaths') {
          const result: BackupMissingPathsResult = { entries: remaining }
          return { ok: true, result }
        }
        if (request.method === 'backupRestore.relocatePath') {
          const params = request.params as { kind: string; id: string; path: string }
          const result = options.relocate
            ? options.relocate(params)
            : { kind: params.kind, id: params.id, path: params.path }
          remaining = remaining.filter(
            (entry) => !(entry.kind === params.kind && entry.id === params.id)
          )
          return { ok: true, result }
        }
        throw new Error(`Unexpected RPC method ${String(request.method)}`)
      } catch (error) {
        return {
          ok: false,
          error: {
            code: 'runtime_error',
            message: error instanceof Error ? error.message : String(error)
          }
        }
      }
    }
    Reflect.set(window.api, 'runtime', { ...window.api.runtime, call })
    Reflect.set(window.api, 'repos', {
      ...window.api.repos,
      pickFolder: async () => options.pickedPath ?? null
    })
    Reflect.set(window.api, 'app', {
      ...window.api.app,
      relaunch: options.relaunch ?? (async () => undefined)
    })
  }
}

export const missingPaths = defineFixture({
  width: 816,
  setup: stubRuntime({ entries }),
  render: () => <MissingPathsDialogHost />,
  interact: async () => {
    await waitFor(() => buttonWithText('Choose folder…'), 'missing path dialog')
  }
})

export const relocatedReload = defineFixture({
  width: 816,
  setup: stubRuntime({
    entries: [entries[0]!],
    pickedPath: '/home/alice/repos/payments-api'
  }),
  render: () => <MissingPathsDialogHost />,
  interact: async () => {
    const button = await waitFor(() => buttonWithText('Choose folder…'), 'missing path dialog')
    button.click()
    await waitFor(
      () =>
        Array.from(document.querySelectorAll('p')).find((paragraph) =>
          paragraph.textContent?.includes('All folders are in place.')
        ),
      'all folders relocated'
    )
  }
})
