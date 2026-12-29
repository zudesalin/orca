import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { getActiveProfileStateLocation } from '../persistence/profile-state/offline-access/profile-state-active-location'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { profileStateRoot } from '../bots/core/profile-state-root'
import {
  getOrcaProfileDirectory,
  getProfileUserDataPath
} from '../orca-profiles/profile-storage-paths'
import {
  getOrcaProfileDataFile,
  getOrcaProfileStateDatabaseFile
} from '../../shared/orca-profiles/profile-state-storage-paths'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../shared/orca-profiles/orca-profiles'
import { isRecord } from './backup-restore-value'

export const BACKUP_RESTORE_DIRECTORY_NAME = 'backup-restore'
export const BACKUP_STATUS_FILE_NAME = 'status.json'
export const BACKUP_RESULT_FILE_NAME = 'last-result.json'
export const BACKUP_PENDING_FILE_NAME = 'pending-restore.json'
export const BACKUP_PRE_RESTORE_DIRECTORY_NAME = 'pre-restore-backups'
export const BACKUP_PRE_RESTORE_PREFIX = 'pre-restore-'
export const BACKUP_AUTO_BACKUPS_DIRECTORY_NAME = 'auto-backups'
export const BACKUP_AUTO_BACKUP_STATUS_FILE_NAME = 'auto-backup-status.json'

export type BackupRestorePaths = {
  root: string
  statusFile: string
  resultFile: string
  pendingFile: string
  tmpRoot: string
  operationsRoot: string
  preRestoreBackupsRoot: string
  workRoot: string
  autoBackupsRoot: string
  autoBackupStatusFile: string
}

export type BackupRestoreEnvironment = {
  userDataPath: string
  botsRootPath: string
  appVersion: string
  platform: NodeJS.Platform
  now: () => number
}

export type ActiveProfileLocation = {
  profileId: string
  profileDirectory: string
  dataFile: string
  databaseFile: string
  profileName?: string
}

export function getBackupRestorePaths(userDataPath: string): BackupRestorePaths {
  const root = join(userDataPath, BACKUP_RESTORE_DIRECTORY_NAME)
  return {
    root,
    statusFile: join(root, BACKUP_STATUS_FILE_NAME),
    resultFile: join(root, BACKUP_RESULT_FILE_NAME),
    pendingFile: join(root, BACKUP_PENDING_FILE_NAME),
    tmpRoot: join(root, 'tmp'),
    operationsRoot: join(root, 'operations'),
    preRestoreBackupsRoot: join(root, BACKUP_PRE_RESTORE_DIRECTORY_NAME),
    workRoot: join(root, 'work'),
    autoBackupsRoot: join(userDataPath, BACKUP_AUTO_BACKUPS_DIRECTORY_NAME),
    autoBackupStatusFile: join(root, BACKUP_AUTO_BACKUP_STATUS_FILE_NAME)
  }
}

function fallbackAppDataPath(home: string): string {
  if (process.platform === 'darwin') {
    return join(home, 'Library', 'Application Support')
  }
  if (process.platform === 'win32') {
    return process.env.APPDATA || join(home, 'AppData', 'Roaming')
  }
  return process.env.XDG_CONFIG_HOME || join(home, '.config')
}

export function resolveBotsRootPath(userDataPath: string): string {
  const home = homedir()
  const appData = hasAppEnvironment()
    ? getAppEnvironment().getPath('appData')
    : fallbackAppDataPath(home)
  const root = profileStateRoot({
    userData: userDataPath,
    appData,
    home,
    xdgDataHome: process.env.XDG_DATA_HOME || undefined
  })
  return join(root, 'bots')
}

export function resolveBackupRestoreEnvironment(userDataPath?: string): BackupRestoreEnvironment {
  const resolvedUserData = userDataPath ?? getProfileUserDataPath()
  return {
    userDataPath: resolvedUserData,
    botsRootPath: resolveBotsRootPath(resolvedUserData),
    appVersion: hasAppEnvironment() ? getAppEnvironment().getVersion() : '0.0.0',
    platform: process.platform,
    now: () => Date.now()
  }
}

function readProfileName(userDataPath: string, profileId: string): string | undefined {
  const indexPath = join(userDataPath, 'orca-profile-index.json')
  for (const candidate of [indexPath, `${indexPath}.bak`]) {
    if (!existsSync(candidate)) {
      continue
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(candidate, 'utf-8'))
      if (!isRecord(parsed)) {
        continue
      }
      const profiles = parsed.profiles
      if (!Array.isArray(profiles)) {
        continue
      }
      for (const profile of profiles) {
        if (isRecord(profile) && profile.id === profileId && typeof profile.name === 'string') {
          return profile.name
        }
      }
    } catch {
      // Try the index backup before giving up.
    }
  }
  return undefined
}

export function resolveActiveProfile(userDataPath: string): ActiveProfileLocation {
  let profileId = DEFAULT_LOCAL_ORCA_PROFILE_ID
  try {
    const location = getActiveProfileStateLocation(userDataPath)
    if (location) {
      profileId = location.profileId
    }
  } catch {
    // A corrupt index falls back to the default local profile directory.
  }
  return {
    profileId,
    profileDirectory: getOrcaProfileDirectory(profileId, userDataPath),
    dataFile: getOrcaProfileDataFile(profileId, userDataPath),
    databaseFile: getOrcaProfileStateDatabaseFile(profileId, userDataPath),
    profileName: readProfileName(userDataPath, profileId)
  }
}

export function platformLabel(platform: string): string {
  if (platform === 'win32') {
    return 'Windows'
  }
  if (platform === 'darwin') {
    return 'macOS'
  }
  if (platform === 'linux') {
    return 'Linux'
  }
  return platform
}
