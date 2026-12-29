import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutoBackupStatus } from '../../../../../shared/backup-restore/auto-backup-contract'
import type {
  BackupRestoreStatus,
  BackupSummary
} from '../../../../../shared/backup-restore/backup-restore-contract'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { useAppStore } from '@/store/index'
import { BackupRestoreSection } from './BackupRestoreSection'

const NOW = Date.UTC(2026, 11, 23, 10, 30, 0)
const BACKUP_PATH = '/home/alice/Documents/orca-backup-20261220-080000.orca-backup'
const EXPORT_PATH = 'C:\\Users\\alice\\Downloads\\orca-backup-20261223-103000.orca-backup'
const AUTO_BACKUP_LATEST_PATH =
  '/home/alice/.config/orca/auto-backups/auto-backup-20261223-030000.orca-backup'
const AUTO_BACKUP_OLDER_PATH =
  '/home/alice/.config/orca/auto-backups/auto-backup-20261222-030000.orca-backup'
const AUTO_BACKUP_LATEST_AT = Date.UTC(2026, 11, 23, 3, 0, 0)
const AUTO_BACKUP_OLDER_AT = Date.UTC(2026, 11, 22, 3, 0, 0)
const AUTO_BACKUP_NEXT_AT = Date.UTC(2026, 11, 24, 3, 0, 0)

const summary: BackupSummary = {
  backupPath: BACKUP_PATH,
  createdAt: '2026-12-20T08:00:00.000Z',
  appVersion: '1.2.3',
  schemaVersion: 1,
  profileStateSchemaVersion: 3,
  sourcePlatform: 'linux',
  sourcePlatformLabel: 'Linux',
  sourceProfileId: 'local-default',
  sourceProfileName: 'Personal',
  fileCount: 14,
  totalBytes: 2_500_000,
  stats: {
    bots: 2,
    projects: 3,
    worktrees: 4,
    botItems: 5,
    chatSessions: 6,
    runs: 7
  },
  redactedSecrets: ['settings.opencodeSessionCookie', 'ui.browserKagiSessionLink'],
  excluded: {
    credentials: ['OS keychain and protected secret slots'],
    runtime: ['logs and caches']
  }
}

const lastExport = {
  backupPath: EXPORT_PATH,
  completedAt: NOW,
  sizeBytes: 2_500_000,
  fileCount: 14
}

function baseStatus(overrides: Partial<BackupRestoreStatus> = {}): BackupRestoreStatus {
  return {
    busy: false,
    activeOperation: null,
    lastExport,
    ...overrides
  }
}

const latestAutoEntry = {
  backupPath: AUTO_BACKUP_LATEST_PATH,
  completedAt: AUTO_BACKUP_LATEST_AT,
  sizeBytes: 2_500_000
}
const olderAutoEntry = {
  backupPath: AUTO_BACKUP_OLDER_PATH,
  completedAt: AUTO_BACKUP_OLDER_AT,
  sizeBytes: 2_350_000
}

function baseAutoStatus(overrides: Partial<AutoBackupStatus> = {}): AutoBackupStatus {
  return {
    enabled: true,
    time: '03:00',
    keepCount: 2,
    running: false,
    nextScheduledAt: AUTO_BACKUP_NEXT_AT,
    backups: [],
    ...overrides
  }
}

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

function dialogElement(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="dialog"]')
}

function stubRuntime(options: {
  status: BackupRestoreStatus | (() => BackupRestoreStatus)
  autoStatus?: AutoBackupStatus | (() => AutoBackupStatus)
  settings?: Partial<GlobalSettings>
  methods?: Record<string, (params: unknown) => unknown>
  relaunch?: () => Promise<void>
}): () => void {
  return () => {
    const state = useAppStore.getState()
    const baseSettings = state.settings ?? getDefaultSettings('/home/fixture')
    useAppStore.setState({
      settings: { ...baseSettings, uiLanguage: 'en', ...options.settings }
    })
    const call = async (request: { method?: string; params?: unknown }) => {
      try {
        if (request.method === 'backupRestore.status') {
          const result = typeof options.status === 'function' ? options.status() : options.status
          return { ok: true, result }
        }
        if (request.method === 'backupRestore.missingPaths') {
          return {
            ok: true,
            result: options.methods?.['backupRestore.missingPaths']
              ? await options.methods['backupRestore.missingPaths'](request.params)
              : { entries: [] }
          }
        }
        if (request.method === 'backupRestore.autoBackupStatus') {
          const result =
            typeof options.autoStatus === 'function'
              ? options.autoStatus()
              : (options.autoStatus ?? baseAutoStatus())
          return { ok: true, result }
        }
        const handler = options.methods?.[request.method ?? '']
        if (!handler) {
          throw new Error(`Unexpected RPC method ${String(request.method)}`)
        }
        return { ok: true, result: await handler(request.params) }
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
    Reflect.set(window.api, 'app', {
      ...window.api.app,
      relaunch: options.relaunch ?? (async () => undefined)
    })
  }
}

async function openConfirmDialog(frame: HTMLElement): Promise<HTMLElement> {
  const sectionButton = buttonWithText('Restore backup', frame)
  if (!sectionButton) {
    throw new Error('Restore backup button not found')
  }
  sectionButton.click()
  return await waitFor(() => dialogElement(), 'confirm dialog')
}

async function confirmRestore(dialog: HTMLElement): Promise<void> {
  const confirmButton = buttonWithText('Restore backup', dialog)
  if (!confirmButton) {
    throw new Error('Confirm restore button not found')
  }
  confirmButton.click()
}

export const noBackups = defineFixture({
  width: 816,
  setup: stubRuntime({ status: baseStatus({ lastExport: undefined }) }),
  render: () => <BackupRestoreSection />
})

export const idle = defineFixture({
  width: 816,
  setup: stubRuntime({ status: baseStatus() }),
  render: () => <BackupRestoreSection />
})

export const missingPathsBanner = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.missingPaths': () => ({
        entries: [
          {
            kind: 'folderWorkspace',
            id: 'ws-1',
            name: 'payments-api',
            path: '/home/alice/work/payments-api'
          },
          {
            kind: 'projectHostSetup',
            id: 'setup-1',
            hostId: 'local',
            name: 'design-system',
            path: 'C:\\Users\\alice\\projects\\design-system',
            targetKind: 'git'
          }
        ]
      })
    }
  }),
  render: () => <BackupRestoreSection />
})

export const exporting = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.export': () => new Promise(() => undefined)
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    buttonWithText('Export backup', frame)?.click()
    await waitFor(() => buttonWithText('Exporting…', frame), 'exporting state')
  }
})

export const exportError = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.export': () => {
        throw new Error('The backup could not be exported.')
      }
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    buttonWithText('Export backup', frame)?.click()
    await waitFor(() => frame.querySelector('[role="alert"]'), 'export error alert')
  }
})

export const confirmDialog = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.inspect': () => ({ canceled: false, backupPath: BACKUP_PATH, summary })
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    const dialog = await openConfirmDialog(frame)
    await waitFor(() => buttonWithText('Cancel', dialog), 'confirm footer')
  }
})

export const restoring = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.inspect': () => ({ canceled: false, backupPath: BACKUP_PATH, summary }),
      'backupRestore.restore': () => new Promise(() => undefined)
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    const dialog = await openConfirmDialog(frame)
    await waitFor(() => buttonWithText('Restore backup', dialog), 'confirm button')
    await confirmRestore(dialog)
    await waitFor(() => buttonWithText('Restoring…', dialog), 'restoring state')
  }
})

export const confirmError = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.inspect': () => ({ canceled: false, backupPath: BACKUP_PATH, summary }),
      'backupRestore.restore': () => {
        throw new Error('The profile database in the backup is not valid Orca profile data.')
      }
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    const dialog = await openConfirmDialog(frame)
    await waitFor(() => buttonWithText('Restore backup', dialog), 'confirm button')
    await confirmRestore(dialog)
    await waitFor(() => dialog.querySelector('[role="alert"]'), 'restore error alert')
  }
})

export const restartPrompt = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    methods: {
      'backupRestore.inspect': () => ({ canceled: false, backupPath: BACKUP_PATH, summary }),
      'backupRestore.restore': () => ({
        status: 'prepared',
        restartRequired: true,
        backupPath: BACKUP_PATH,
        safetyBackupPath:
          '/home/alice/.config/orca/backup-restore/pre-restore-20261223.orca-backup',
        summary
      })
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    const dialog = await openConfirmDialog(frame)
    await waitFor(() => buttonWithText('Restore backup', dialog), 'confirm button')
    await confirmRestore(dialog)
    await waitFor(
      () =>
        Array.from(document.querySelectorAll('p')).find((paragraph) =>
          paragraph.textContent?.includes(
            'is ready. Restart Orca now to merge it into your current data'
          )
        ),
      'restart prompt dialog'
    )
  }
})

export const restartFailed = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus({
      pendingRestore: {
        backupPath: BACKUP_PATH,
        preparedAt: NOW,
        safetyBackupPath:
          '/home/alice/.config/orca/backup-restore/pre-restore-20261223.orca-backup',
        summary
      }
    }),
    relaunch: async () => {
      throw new Error('relaunch unavailable')
    }
  }),
  render: () => <BackupRestoreSection />,
  interact: async (frame) => {
    buttonWithText('Restart Orca now', frame)?.click()
    const dialog = await waitFor(() => dialogElement(), 'restart dialog')
    buttonWithText('Restart Orca now', dialog)?.click()
    await waitFor(
      () =>
        Array.from(document.querySelectorAll('p')).find((paragraph) =>
          paragraph.textContent?.includes('Orca could not restart automatically.')
        ),
      'manual restart instructions'
    )
  }
})

export const pendingRestart = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus({
      pendingRestore: {
        backupPath: BACKUP_PATH,
        preparedAt: NOW,
        safetyBackupPath:
          '/home/alice/.config/orca/backup-restore/pre-restore-20261223.orca-backup',
        summary
      }
    })
  }),
  render: () => <BackupRestoreSection />
})

export const restored = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus({
      lastRestore: {
        status: 'applied',
        completedAt: NOW,
        backupPath: BACKUP_PATH,
        safetyBackupPath:
          '/home/alice/.config/orca/backup-restore/pre-restore-20261223.orca-backup',
        signInRequired: true
      }
    })
  }),
  render: () => <BackupRestoreSection />
})

export const rolledBack = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus({
      lastRestore: {
        status: 'rolled-back',
        completedAt: NOW,
        backupPath: BACKUP_PATH,
        safetyBackupPath:
          '/home/alice/.config/orca/backup-restore/pre-restore-20261223.orca-backup',
        error: 'injected commit failure'
      }
    })
  }),
  render: () => <BackupRestoreSection />
})

export const autoBackupEnabled = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    autoStatus: baseAutoStatus({
      lastAttempt: {
        startedAt: AUTO_BACKUP_LATEST_AT,
        completedAt: AUTO_BACKUP_LATEST_AT + 4_000,
        status: 'success',
        trigger: 'scheduled',
        backupPath: AUTO_BACKUP_LATEST_PATH,
        sizeBytes: latestAutoEntry.sizeBytes
      },
      lastSuccess: latestAutoEntry,
      backups: [latestAutoEntry]
    })
  }),
  render: () => <BackupRestoreSection />
})

export const autoBackupDisabled = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    settings: { autoBackupEnabled: false },
    autoStatus: baseAutoStatus({
      enabled: false,
      nextScheduledAt: undefined
    })
  }),
  render: () => <BackupRestoreSection />
})

export const autoBackupList = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    autoStatus: baseAutoStatus({
      lastAttempt: {
        startedAt: AUTO_BACKUP_LATEST_AT,
        completedAt: AUTO_BACKUP_LATEST_AT + 4_000,
        status: 'success',
        trigger: 'scheduled',
        backupPath: AUTO_BACKUP_LATEST_PATH,
        sizeBytes: latestAutoEntry.sizeBytes
      },
      lastSuccess: latestAutoEntry,
      backups: [latestAutoEntry, olderAutoEntry]
    })
  }),
  render: () => <BackupRestoreSection />
})

export const autoBackupFailed = defineFixture({
  width: 816,
  setup: stubRuntime({
    status: baseStatus(),
    autoStatus: baseAutoStatus({
      lastAttempt: {
        startedAt: AUTO_BACKUP_LATEST_AT,
        completedAt: AUTO_BACKUP_LATEST_AT + 1_500,
        status: 'failed',
        trigger: 'scheduled',
        error: 'The backup could not be exported. ENOSPC: no space left on device.'
      },
      lastSuccess: olderAutoEntry,
      backups: [olderAutoEntry]
    })
  }),
  render: () => <BackupRestoreSection />
})
