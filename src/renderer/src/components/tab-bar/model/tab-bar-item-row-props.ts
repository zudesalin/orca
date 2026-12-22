import { shallow } from '@/store/shallow'
import type { GitFileStatus } from '../../../../../shared/git/status/git-status-types'
import type { DropIndicator } from '../strip/drop-indicator'
import type { TabBarItem } from './tab-bar-item-model'
import type { TabBarItemActions } from './use-tab-bar-item-actions'

// Why only values and `actions`: anything a tab draws must be a compared prop, or a skipped render shows it stale.
export type TabBarItemRowProps = {
  item: TabBarItem
  actions: TabBarItemActions
  worktreeId: string
  groupId: string
  generatedTabTitlesEnabled: boolean
  tabCount: number
  hasTabsToLeft: boolean
  hasTabsToRight: boolean
  isActive: boolean
  isExpanded: boolean
  /** Live agent from the status projection so mid-chat harness switches update the tab icon without mutating layout. */
  liveAgent?: string
  /** Display-only disambiguated label for colliding plain-shell tabs in this worktree. */
  displayTitleOverride?: string
  /** Underlying folder title for `displayTitleOverride`, kept as a primitive for memo equality. */
  displayTitleBase?: string
  dropIndicator: DropIndicator
  canToggleViewMode: boolean
  isChatView: boolean
  /** Unified tab whose view mode the terminal tab toggles; absent when it has none. */
  viewModeTabId: string | undefined
  canDuplicate: boolean
  canCloseSplitPane: boolean
  /** This editor tab's own status, so a git status write re-renders only the tabs it changed. */
  gitStatus: GitFileStatus | null
}

// Why field-by-field: the strip rebuilds every `item` and its `data` on any tab write, so identity never survives.
export function sameTabBarItemRowProps(
  previous: TabBarItemRowProps,
  next: TabBarItemRowProps
): boolean {
  const { item: previousItem, ...previousRest } = previous
  const { item: nextItem, ...nextRest } = next
  const { data: previousData, ...previousIdentity } = previousItem
  const { data: nextData, ...nextIdentity } = nextItem
  return (
    shallow(previousRest, nextRest) &&
    shallow(previousIdentity, nextIdentity) &&
    shallow(previousData, nextData)
  )
}
