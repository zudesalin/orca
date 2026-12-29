// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AutoBackupStatus } from '../../../../../shared/backup-restore/auto-backup-contract'
import type {
  BackupRestoreStatus,
  BackupSummary
} from '../../../../../shared/backup-restore/backup-restore-contract'
import { useAppStore } from '@/store/index'
import { MissingPathsDialogHost } from '../../backup-restore/MissingPathsDialogHost'
import { BackupRestoreSection } from './BackupRestoreSection'

const PIPED_PATH = '/home/alice/work/payments-api'
const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.call }))

const NOW = Date.UTC(2026, 11, 23, 10, 30, 0)
const BACKUP_PATH = '/home/alice/Documents/orca-backup-20261220-080000.orca-backup'
const EXPORT_PATH = 'C:\\Users\\alice\\Downloads\\orca-backup-20261223-103000.orca-backup'
const AUTO_BACKUP_PATH =
  '/home/alice/.config/orca/auto-backups/auto-backup-20261223-030000.orca-backup'
const AUTO_BACKUP_OLDER_PATH =
  '/home/alice/.config/orca/auto-backups/auto-backup-20261222-030000.orca-backup'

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

function baseStatus(overrides: Partial<BackupRestoreStatus> = {}): BackupRestoreStatus {
  return {
    busy: false,
    activeOperation: null,
    ...overrides
  }
}

function setRelaunch(impl: () => Promise<void>): ReturnType<typeof vi.fn> {
  const relaunch = vi.fn(impl)
  Reflect.set(window, 'api', { app: { relaunch } })
  return relaunch
}

function idleAutoStatus(overrides: Partial<AutoBackupStatus> = {}): AutoBackupStatus {
  return {
    enabled: true,
    time: '03:00',
    keepCount: 2,
    running: false,
    nextScheduledAt: NOW + 24 * 60 * 60 * 1000,
    backups: [],
    ...overrides
  }
}

function serve(
  status: () => BackupRestoreStatus,
  handlers: Record<string, (params: unknown) => unknown> = {},
  autoStatus?: AutoBackupStatus | (() => AutoBackupStatus)
): void {
  mocks.call.mockImplementation(async (_target: unknown, method: string, params: unknown) => {
    if (method === 'backupRestore.status') {
      return status()
    }
    if (method === 'backupRestore.missingPaths' && !handlers[method]) {
      return { entries: [] }
    }
    if (method === 'backupRestore.autoBackupStatus') {
      return typeof autoStatus === 'function' ? autoStatus() : (autoStatus ?? idleAutoStatus())
    }
    const handler = handlers[method]
    if (!handler) {
      throw new Error(`Unexpected RPC method ${method}`)
    }
    return handler(params)
  })
}

afterEach(() => {
  cleanup()
  mocks.call.mockReset()
  Reflect.deleteProperty(window, 'api')
  useAppStore.setState({ settingsSearchQuery: '' })
})

describe('BackupRestoreSection', () => {
  it('exports a backup and refreshes the last backup details', async () => {
    let current = baseStatus()
    serve(() => current, {
      'backupRestore.export': () => {
        current = baseStatus({
          lastExport: {
            backupPath: EXPORT_PATH,
            completedAt: NOW,
            sizeBytes: 2_500_000,
            fileCount: 14
          }
        })
        return {
          canceled: false,
          backupPath: EXPORT_PATH,
          summary: { ...summary, backupPath: EXPORT_PATH },
          sizeBytes: 2_500_000
        }
      }
    })
    render(<BackupRestoreSection />)

    expect(await screen.findByText('No backup has been exported yet.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Export backup' }))

    await screen.findByText(EXPORT_PATH)
    expect(mocks.call).toHaveBeenCalledWith({ kind: 'local' }, 'backupRestore.export', {})
    expect(screen.getByText(/14 files/)).toBeTruthy()
    expect(screen.queryByText('No backup has been exported yet.')).toBeNull()
  })

  it('disables both actions while an export is in progress', async () => {
    let resolveExport!: (value: unknown) => void
    const exportPromise = new Promise((resolve) => {
      resolveExport = resolve
    })
    serve(() => baseStatus(), {
      'backupRestore.export': () => exportPromise
    })
    render(<BackupRestoreSection />)
    await screen.findByText('No backup has been exported yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Export backup' }))
    const exporting = await screen.findByRole('button', { name: 'Exporting…' })
    expect(exporting.hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Restore backup' }).hasAttribute('disabled')).toBe(
      true
    )

    resolveExport({ canceled: true })
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Exporting…' })).toBeNull())
    expect(screen.getByRole('button', { name: 'Restore backup' }).hasAttribute('disabled')).toBe(
      false
    )
  })

  it('shows restore details, asks for confirmation and prompts for a restart', async () => {
    const relaunch = setRelaunch(async () => undefined)
    let current = baseStatus()
    serve(() => current, {
      'backupRestore.inspect': () => ({ canceled: false, backupPath: BACKUP_PATH, summary }),
      'backupRestore.restore': (params) => {
        current = baseStatus({
          pendingRestore: {
            backupPath: BACKUP_PATH,
            preparedAt: NOW,
            safetyBackupPath: '/tmp/pre-restore.orca-backup',
            summary
          }
        })
        expect(params).toEqual({ backupPath: BACKUP_PATH, confirm: true })
        return {
          status: 'prepared',
          restartRequired: true,
          backupPath: BACKUP_PATH,
          safetyBackupPath: '/tmp/pre-restore.orca-backup',
          summary
        }
      }
    })
    render(<BackupRestoreSection />)
    await screen.findByText('No backup has been exported yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    const confirmDialog = await screen.findByRole('dialog')
    expect(within(confirmDialog).getByText('Restore this backup?')).toBeTruthy()
    expect(within(confirmDialog).getByText('Linux')).toBeTruthy()
    expect(within(confirmDialog).getByText('1.2.3')).toBeTruthy()
    expect(within(confirmDialog).getByText('Personal')).toBeTruthy()
    expect(within(confirmDialog).getByText(/14 files/)).toBeTruthy()
    expect(
      within(confirmDialog).getByText(
        '2 bots · 3 projects · 4 worktrees · 5 items · 6 chats · 7 runs'
      )
    ).toBeTruthy()
    expect(within(confirmDialog).getByText(BACKUP_PATH)).toBeTruthy()
    expect(
      within(confirmDialog).getByText('settings.opencodeSessionCookie, ui.browserKagiSessionLink')
    ).toBeTruthy()
    expect(
      within(confirmDialog).getByText(
        'Incremental merge: current local data is kept. Backup data fills in what is missing and updates only older local items.'
      )
    ).toBeTruthy()
    expect(
      within(confirmDialog).getByText(
        'Sign-in sessions and machine-bound credentials are not included; local credentials are kept, and you will sign in again only if needed.'
      )
    ).toBeTruthy()

    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Restore backup' }))

    const restartDialog = await screen.findByText(
      'The backup from /home/alice/Documents/orca-backup-20261220-080000.orca-backup is ready. Restart Orca now to merge it into your current data; newer local data is kept until then.'
    )
    const dialog = restartDialog.closest('[role="dialog"]')
    if (!(dialog instanceof HTMLElement)) {
      throw new Error('Restart dialog not found')
    }
    expect(mocks.call).toHaveBeenCalledWith({ kind: 'local' }, 'backupRestore.restore', {
      backupPath: BACKUP_PATH,
      confirm: true
    })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart Orca now' }))
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1))
  })

  it('shows manual restart instructions when automatic relaunch fails', async () => {
    setRelaunch(async () => {
      throw new Error('relaunch unavailable')
    })
    serve(() =>
      baseStatus({
        pendingRestore: {
          backupPath: BACKUP_PATH,
          preparedAt: NOW,
          safetyBackupPath: '/tmp/pre-restore.orca-backup',
          summary
        }
      })
    )
    render(<BackupRestoreSection />)

    await screen.findByText(
      'Prepared from /home/alice/Documents/orca-backup-20261220-080000.orca-backup. The backup will be merged the next time Orca starts.'
    )
    const bannerButton = screen
      .getAllByRole('button', { name: 'Restart Orca now' })
      .find((button) => !button.closest('[role="dialog"]'))
    if (!bannerButton) {
      throw new Error('Restart banner button not found')
    }
    fireEvent.click(bannerButton)

    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart Orca now' }))

    expect(
      await within(dialog).findByText(
        'Orca could not restart automatically. Quit Orca completely, then open it again to finish restoring.'
      )
    ).toBeTruthy()
  })

  it('surfaces inspection and restore errors', async () => {
    let inspectError = true
    serve(() => baseStatus(), {
      'backupRestore.inspect': () => {
        if (inspectError) {
          throw new Error('The backup archive contains an unsafe file path and was rejected.')
        }
        return { canceled: false, backupPath: BACKUP_PATH, summary }
      },
      'backupRestore.restore': () => {
        throw new Error('The profile database in the backup is not valid Orca profile data.')
      }
    })
    render(<BackupRestoreSection />)
    await screen.findByText('No backup has been exported yet.')

    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    const sectionAlert = await screen.findByRole('alert')
    expect(sectionAlert.textContent).toContain(
      'The backup archive contains an unsafe file path and was rejected.'
    )

    inspectError = false
    fireEvent.click(screen.getByRole('button', { name: 'Restore backup' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restore backup' }))

    const dialogAlert = await within(dialog).findByRole('alert')
    expect(dialogAlert.textContent).toContain(
      'The profile database in the backup is not valid Orca profile data.'
    )
    expect(within(dialog).getByRole('button', { name: 'Restore backup' })).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('reports applied and rolled back restore results', async () => {
    serve(() =>
      baseStatus({
        lastRestore: {
          status: 'applied',
          completedAt: NOW,
          backupPath: BACKUP_PATH,
          safetyBackupPath: '/tmp/pre-restore.orca-backup',
          signInRequired: true
        }
      })
    )
    render(<BackupRestoreSection />)

    expect(await screen.findByText('Backup restored and merged')).toBeTruthy()
    expect(screen.getByText('Sign in again to reconnect your accounts and sync.')).toBeTruthy()
    expect(
      screen.getByText(
        'Newer local data was kept; missing data from the backup was added. Your local sign-in credentials were kept.'
      )
    ).toBeTruthy()
    expect(screen.getByText(new RegExp(BACKUP_PATH))).toBeTruthy()

    cleanup()
    serve(() =>
      baseStatus({
        lastRestore: {
          status: 'rolled-back',
          completedAt: NOW,
          backupPath: BACKUP_PATH,
          safetyBackupPath: '/tmp/pre-restore.orca-backup',
          error: 'injected commit failure'
        }
      })
    )
    render(<BackupRestoreSection />)

    expect(await screen.findByText('Restore was rolled back')).toBeTruthy()
    expect(screen.getByText('Your previous data was kept.')).toBeTruthy()
    expect(screen.getByText('injected commit failure')).toBeTruthy()
  })

  it('shows automatic backup settings and saves toggle, time and backup now', async () => {
    const updateSettings = vi.fn()
    const autoEntry = {
      backupPath: AUTO_BACKUP_PATH,
      completedAt: NOW,
      sizeBytes: 2_500_000
    }
    let currentAuto = idleAutoStatus()
    serve(
      () => baseStatus(),
      {
        'backupRestore.runAutoBackup': () => {
          currentAuto = idleAutoStatus({
            lastAttempt: {
              startedAt: NOW,
              completedAt: NOW,
              status: 'success',
              trigger: 'manual',
              backupPath: AUTO_BACKUP_PATH,
              sizeBytes: autoEntry.sizeBytes
            },
            lastSuccess: autoEntry,
            backups: [autoEntry]
          })
          return currentAuto
        }
      },
      () => currentAuto
    )
    render(
      <BackupRestoreSection
        settings={{ autoBackupEnabled: true, autoBackupTime: '03:00' }}
        updateSettings={updateSettings}
      />
    )

    expect(await screen.findByText('No automatic backup has run yet.')).toBeTruthy()
    expect(screen.getByText(/Keeps the 2 most recent automatic backups/)).toBeTruthy()
    expect(screen.getByText(/Next automatic backup/)).toBeTruthy()

    fireEvent.click(screen.getByRole('switch', { name: 'Daily automatic backup' }))
    expect(updateSettings).toHaveBeenCalledWith({ autoBackupEnabled: false })

    const timeInput = screen.getByLabelText('Backup time')
    fireEvent.change(timeInput, { target: { value: '04:30' } })
    expect(updateSettings).toHaveBeenCalledWith({ autoBackupTime: '04:30' })

    fireEvent.click(screen.getByRole('button', { name: 'Back up now' }))
    expect(await screen.findByText('Automatic backups')).toBeTruthy()
    expect(mocks.call).toHaveBeenCalledWith({ kind: 'local' }, 'backupRestore.runAutoBackup', null)
    expect(screen.getByText(/2\.4 MB|2\.5 MB/)).toBeTruthy()
    expect(screen.getByText(/Succeeded/)).toBeTruthy()
  })

  it('shows automatic backup as off and keeps the time control readable', async () => {
    serve(() => baseStatus(), {}, idleAutoStatus({ enabled: false, nextScheduledAt: undefined }))
    render(
      <BackupRestoreSection
        settings={{ autoBackupEnabled: false, autoBackupTime: '03:00' }}
        updateSettings={vi.fn()}
      />
    )

    expect(await screen.findByText('Automatic backup is off.')).toBeTruthy()
    expect(
      screen.getByRole('switch', { name: 'Daily automatic backup' }).getAttribute('aria-checked')
    ).toBe('false')
    expect((screen.getByLabelText('Backup time') as HTMLInputElement).value).toBe('03:00')
  })

  it('shows the last automatic backup error and keeps listing older backups', async () => {
    const olderEntry = {
      backupPath: AUTO_BACKUP_OLDER_PATH,
      completedAt: NOW - 24 * 60 * 60 * 1000,
      sizeBytes: 2_350_000
    }
    serve(
      () => baseStatus(),
      {},
      idleAutoStatus({
        lastAttempt: {
          startedAt: NOW,
          completedAt: NOW,
          status: 'failed',
          trigger: 'scheduled',
          error: 'ENOSPC: no space left on device'
        },
        lastSuccess: olderEntry,
        backups: [olderEntry]
      })
    )
    render(
      <BackupRestoreSection
        settings={{ autoBackupEnabled: true, autoBackupTime: '03:00' }}
        updateSettings={vi.fn()}
      />
    )

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('ENOSPC: no space left on device')
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByText('Automatic backups')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Restore' })).toBeTruthy()
  })

  it('restores an automatic backup through the existing inspect and confirm flow', async () => {
    const relaunch = setRelaunch(async () => undefined)
    const autoEntry = {
      backupPath: AUTO_BACKUP_PATH,
      completedAt: NOW,
      sizeBytes: 2_500_000
    }
    const autoSummary: BackupSummary = { ...summary, backupPath: AUTO_BACKUP_PATH }
    serve(
      () => baseStatus(),
      {
        'backupRestore.inspect': (params) => {
          expect(params).toEqual({ path: AUTO_BACKUP_PATH })
          return { canceled: false, backupPath: AUTO_BACKUP_PATH, summary: autoSummary }
        },
        'backupRestore.restore': (params) => {
          expect(params).toEqual({ backupPath: AUTO_BACKUP_PATH, confirm: true })
          return {
            status: 'prepared',
            restartRequired: true,
            backupPath: AUTO_BACKUP_PATH,
            safetyBackupPath: '/tmp/pre-restore.orca-backup',
            summary: autoSummary
          }
        }
      },
      idleAutoStatus({ backups: [autoEntry], lastSuccess: autoEntry })
    )
    render(
      <BackupRestoreSection
        settings={{ autoBackupEnabled: true, autoBackupTime: '03:00' }}
        updateSettings={vi.fn()}
      />
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
    const confirmDialog = await screen.findByRole('dialog')
    expect(within(confirmDialog).getByText(AUTO_BACKUP_PATH)).toBeTruthy()
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Restore backup' }))

    const restartDialog = await screen.findByText(
      new RegExp(`The backup from ${AUTO_BACKUP_PATH} is ready`)
    )
    const dialog = restartDialog.closest('[role="dialog"]')
    if (!(dialog instanceof HTMLElement)) {
      throw new Error('Restart dialog not found')
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Restart Orca now' }))
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1))
  })
})

describe('MissingPathsDialogHost', () => {
  it('lists missing folders, relocates the chosen folder and reloads', async () => {
    const relaunch = vi.fn(async () => undefined)
    const pickFolder = vi.fn(async () => PIPED_PATH)
    Reflect.set(window, 'api', { app: { relaunch }, repos: { pickFolder } })
    serve(() => baseStatus(), {
      'backupRestore.missingPaths': () => ({
        entries: [
          {
            kind: 'folderWorkspace',
            id: 'ws-1',
            name: 'payments-api',
            path: '/old/machine/payments-api'
          }
        ]
      }),
      'backupRestore.relocatePath': (params) => params
    })
    render(<MissingPathsDialogHost />)

    const dialog = await screen.findByRole('dialog')
    expect(
      within(dialog).getByText('Some folders on this computer could not be found')
    ).toBeTruthy()
    expect(within(dialog).getByText('payments-api')).toBeTruthy()
    expect(within(dialog).getByText('/old/machine/payments-api')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Choose folder…' }))

    expect(
      await within(dialog).findByText(
        'All folders are in place. Reload Orca to load your workspaces, sessions and attachments.'
      )
    ).toBeTruthy()
    expect(pickFolder).toHaveBeenCalledTimes(1)
    expect(mocks.call).toHaveBeenCalledWith({ kind: 'local' }, 'backupRestore.relocatePath', {
      kind: 'folderWorkspace',
      id: 'ws-1',
      path: PIPED_PATH
    })

    fireEvent.click(within(dialog).getByRole('button', { name: 'Reload Orca' }))
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1))
  })
})
