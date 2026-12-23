import { translateSearchKeyword } from '../search/settings-search-keywords'
import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getGeneralComputerSyncSearchEntries = createLocalizedCatalog(() => ({
  sync: {
    id: 'general-cross-computer-sync',
    title: translate('settings.general.computerSync.title', 'Cross-computer sync'),
    description: translate(
      'settings.general.computerSync.description',
      'Bidirectional sync of bots, projects, workspaces, settings, items and completed bot chats between paired Orca computers.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.computerSync.keywordSync', 'sync'),
      ...translateSearchKeyword('settings.general.computerSync.keywordComputer', 'computer'),
      ...translateSearchKeyword('settings.general.computerSync.keywordCross', 'cross-computer'),
      ...translateSearchKeyword('settings.general.computerSync.keywordPaired', 'paired'),
      ...translateSearchKeyword('settings.general.computerSync.keywordBots', 'bots'),
      ...translateSearchKeyword('settings.general.computerSync.keywordProjects', 'projects'),
      ...translateSearchKeyword('settings.general.computerSync.keywordItems', 'items'),
      ...translateSearchKeyword('settings.general.computerSync.keywordBackup', 'backup'),
      translate('settings.general.computerSync.title', 'Cross-computer sync')
    ]
  }
}))
