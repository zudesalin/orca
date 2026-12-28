import { searchKeywords } from '../search/settings-search-keywords'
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
    keywords: searchKeywords([
      ['settings.general.computerSync.keywordSync', 'sync'],
      ['settings.general.computerSync.keywordComputer', 'computer'],
      ['settings.general.computerSync.keywordCross', 'cross-computer'],
      ['settings.general.computerSync.keywordPaired', 'paired'],
      ['settings.general.computerSync.keywordBots', 'bots'],
      ['settings.general.computerSync.keywordProjects', 'projects'],
      ['settings.general.computerSync.keywordItems', 'items'],
      ['settings.general.computerSync.keywordBackup', 'backup'],
      translate('settings.general.computerSync.title', 'Cross-computer sync')
    ])
  }
}))
