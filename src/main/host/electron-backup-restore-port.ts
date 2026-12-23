import { dialog, type FileFilter } from 'electron'
import { join } from 'node:path'
import { BACKUP_FILE_EXTENSION } from '../../shared/backup-restore/backup-restore-contract'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { translateMain } from '../i18n/main-i18n'
import type { BackupRestoreEnvironment } from '../backup-restore/backup-restore-paths'
import { setBackupRestorePort, type BackupRestorePort } from '../backup-restore/backup-restore-port'

function compactDialogTimestamp(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours()
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

function ensureBackupExtension(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith(BACKUP_FILE_EXTENSION) || lower.endsWith('.zip')) {
    return filePath
  }
  return `${filePath}${BACKUP_FILE_EXTENSION}`
}

function defaultExportPath(environment: BackupRestoreEnvironment): string {
  let directory = environment.userDataPath
  if (hasAppEnvironment()) {
    try {
      const downloads = getAppEnvironment().getPath('downloads')
      if (downloads) {
        directory = downloads
      }
    } catch {
      // Fall back to the user data directory when downloads is unavailable.
    }
  }
  return join(
    directory,
    `orca-backup-${compactDialogTimestamp(new Date(environment.now()))}${BACKUP_FILE_EXTENSION}`
  )
}

function backupFilters(): FileFilter[] {
  return [
    {
      name: translateMain('settings.general.backupRestore.backupFileFilter', 'Orca backup'),
      extensions: ['orca-backup', 'zip']
    }
  ]
}

async function chooseExportPath(environment: BackupRestoreEnvironment): Promise<string | null> {
  const result = await dialog.showSaveDialog({
    title: translateMain('settings.general.backupRestore.exportDialogTitle', 'Export backup'),
    defaultPath: defaultExportPath(environment),
    filters: backupFilters(),
    properties: ['createDirectory', 'showOverwriteConfirmation']
  })
  if (result.canceled || !result.filePath) {
    return null
  }
  return ensureBackupExtension(result.filePath)
}

async function chooseBackupPath(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: translateMain('settings.general.backupRestore.openDialogTitle', 'Choose a backup file'),
    properties: ['openFile'],
    filters: backupFilters()
  })
  if (result.canceled || result.filePaths.length === 0) {
    return null
  }
  return result.filePaths[0] ?? null
}

export const electronBackupRestorePort: BackupRestorePort = {
  translate: (key, fallback) => translateMain(key, fallback),
  chooseExportPath,
  chooseBackupPath
}

export function installElectronBackupRestorePort(): void {
  setBackupRestorePort(electronBackupRestorePort)
}
