import type { BackupRestoreEnvironment } from './backup-restore-paths'

export type BackupRestorePort = {
  translate(key: string, fallback: string): string
  chooseExportPath(environment: BackupRestoreEnvironment): Promise<string | null>
  chooseBackupPath(): Promise<string | null>
}

let currentPort: BackupRestorePort | null = null

export function setBackupRestorePort(port: BackupRestorePort | null): void {
  currentPort = port
}

export function getBackupRestorePort(): BackupRestorePort | null {
  return currentPort
}

export function translateBackupRestore(key: string, fallback: string): string {
  return currentPort?.translate(key, fallback) ?? fallback
}
