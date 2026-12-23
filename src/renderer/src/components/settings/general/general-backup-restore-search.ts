import { translateSearchKeyword } from '../search/settings-search-keywords'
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
    keywords: [
      ...translateSearchKeyword('settings.general.backupRestore.keywordBackup', 'backup'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordRestore', 'restore'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordExport', 'export'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordImport', 'import'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordPortable', 'portable'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordMigrate', 'migrate'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordLocalData', 'local data'),
      ...translateSearchKeyword('settings.general.backupRestore.keywordZip', 'zip archive'),
      translate('settings.general.backupRestore.title', 'Backup & restore')
    ]
  }
}))
