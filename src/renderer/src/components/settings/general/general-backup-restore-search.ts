import { searchKeywords } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralBackupRestoreSearchEntries = createLocalizedCatalog(() => ({
  backupRestore: {
    id: 'general-backup-restore',
    title: translate('settings.general.backupRestore.title', 'Backup & restore'),
    description: translate(
      'settings.general.backupRestore.description',
      'Export all local Orca data to a portable archive and restore it on this or another computer.'
    ),
    keywords: searchKeywords([
      ['settings.general.backupRestore.keywordBackup', 'backup'],
      ['settings.general.backupRestore.keywordRestore', 'restore'],
      ['settings.general.backupRestore.keywordExport', 'export'],
      ['settings.general.backupRestore.keywordImport', 'import'],
      ['settings.general.backupRestore.keywordPortable', 'portable'],
      ['settings.general.backupRestore.keywordMigrate', 'migrate'],
      ['settings.general.backupRestore.keywordLocalData', 'local data'],
      ['settings.general.backupRestore.keywordZip', 'zip archive'],
      translate('settings.general.backupRestore.title', 'Backup & restore')
    ])
  },
  autoBackup: {
    id: 'general-backup-restore-auto',
    title: translate('settings.general.backupRestore.auto.title', 'Automatic backup'),
    description: translate(
      'settings.general.backupRestore.auto.description',
      'Back up all local Orca data every day in the background and keep the 2 most recent automatic backups.'
    ),
    keywords: searchKeywords([
      ['settings.general.backupRestore.auto.keywordAutomatic', 'automatic backup'],
      ['settings.general.backupRestore.auto.keywordAuto', 'auto backup'],
      ['settings.general.backupRestore.auto.keywordDaily', 'daily'],
      ['settings.general.backupRestore.auto.keywordSchedule', 'schedule'],
      ['settings.general.backupRestore.auto.keywordRotate', 'rotate keep 2'],
      translate('settings.general.backupRestore.auto.title', 'Automatic backup'),
      translate('settings.general.backupRestore.title', 'Backup & restore')
    ])
  }
}))
