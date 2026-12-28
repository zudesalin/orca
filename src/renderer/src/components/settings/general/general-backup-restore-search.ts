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
  }
}))
