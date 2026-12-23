import { BACKUP_FILE_EXTENSION } from '../../shared/backup-restore/backup-restore-contract'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import {
  resolveBackupRestoreEnvironment,
  type BackupRestoreEnvironment
} from './backup-restore-paths'
import { getBackupRestorePort } from './backup-restore-port'

export function backupEnvironment(): BackupRestoreEnvironment {
  return resolveBackupRestoreEnvironment(getProfileUserDataPath())
}

export function ensureBackupExtension(filePath: string): string {
  const lower = filePath.toLowerCase()
  if (lower.endsWith(BACKUP_FILE_EXTENSION) || lower.endsWith('.zip')) {
    return filePath
  }
  return `${filePath}${BACKUP_FILE_EXTENSION}`
}

export async function chooseExportPath(
  environment: BackupRestoreEnvironment
): Promise<string | null> {
  return (await getBackupRestorePort()?.chooseExportPath(environment)) ?? null
}

export async function chooseBackupPath(): Promise<string | null> {
  return (await getBackupRestorePort()?.chooseBackupPath()) ?? null
}
