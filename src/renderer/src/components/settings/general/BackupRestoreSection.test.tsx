// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  BackupRestoreStatus,
  BackupSummary
} from '../../../../../shared/backup-restore/backup-restore-contract'
import { useAppStore } from '@/store/index'
import { BackupRestoreSection } from './BackupRestoreSection'

const mocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.call }))

const NOW = Date.UTC(2026, 11, 23, 10, 30, 0)
const BACKUP_PATH = '/home/alice/Documents/orca-backup-20261220-080000.orca-backup'
const EXPORT_PATH = 'C:\\Users\\alice\\Downloads\\orca-backup-20261223-103000.orca-backup'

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

function serve(
  status: () => BackupRestoreStatus,
  handlers: Record<string, (params: unknown) => unknown> = {}
): void {
  mocks.call.mockImplementation(async (_target: unknown, method: string, params: unknown) => {
    if (method === 'backupRestore.status') {
      return status()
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
        'All current local Orca data will be replaced with this backup.'
      )
    ).toBeTruthy()
    expect(
      within(confirmDialog).getByText(
        'Sign-in sessions and machine-bound credentials are not included, so you will need to sign in again.'
      )
    ).toBeTruthy()

    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Restore backup' }))

    const restartDialog = await screen.findByText(
      'The backup from /home/alice/Documents/orca-backup-20261220-080000.orca-backup is ready. Restart Orca now to apply it; your current data is kept until the restore completes.'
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
      'Prepared from /home/alice/Documents/orca-backup-20261220-080000.orca-backup. The restore applies the next time Orca starts.'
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

    expect(await screen.findByText('Backup restored')).toBeTruthy()
    expect(screen.getByText('Sign in again to reconnect your accounts and sync.')).toBeTruthy()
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
})
