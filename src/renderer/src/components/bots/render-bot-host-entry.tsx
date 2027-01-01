import React from 'react'
import type { PreloadableLazyComponent } from '@/app-shell/startup/lazy-with-retry'
import type { SidebarHostOption } from '@/components/sidebar/worktree-list/controls/sidebar-host-options'
import { getHostHeaderDetail } from '@/components/sidebar/worktree-list/rows/host-header-detail'
import type { useTranslate } from '@/i18n/use-translate'
import {
  translateExecutionHostDetail,
  translateHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-label'
import { botRefKey } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import type { Bot } from '../../../../shared/bot-types'
import type { BotGroup } from '../../../../shared/bots/groups/bot-group'
import { botGroupMemberBots } from '../../../../shared/bots/groups/bot-group-roster'
import type { BotHostDisplayRow, BotHostEntryBase } from '../../../../shared/bots/bot-host-groups'
import { botHostGroupCollapseKey } from '../../../../shared/sidebar-list/hosts/host-group-tone'
import type { BotSidebarEntry as BotSidebarEntryComponent } from './sidebar/rows/BotSidebarEntry'
import { BotFolderRow } from './folders/BotFolderRow'
import type { FolderRow } from './folders/bot-sidebar-folders'
import type { useBotsActiveHome } from './sidebar/ordering/bots-keyboard-cycle-publication'
import { BotGroupRow } from './sidebar/rows/BotGroupRow'
import { BotHostHeaderRow } from './BotHostHeaderRow'
import { BotSidebarDragFrame } from './sidebar/ordering/BotSidebarDragFrame'
import type { useBotGroupDelete } from './groups/use-bot-group-delete'
import type { useBotSidebarList } from './sidebar/use-bot-sidebar-list'
import type { useBotSidebarRename } from './sidebar/use-bot-sidebar-rename'
import type { useBotSidebarReorder } from './sidebar/ordering/use-bot-sidebar-reorder'
import type { useBotSidebarSearch } from './sidebar/use-bot-sidebar-search'
import type {
  BotSidebarSelectionEntry,
  useBotSidebarSelection
} from './sidebar/ordering/use-bot-sidebar-selection'
import type { useReviewFolder } from './sharing/use-review-folder'

type BotEntryComponent = typeof BotSidebarEntryComponent

type BotHostEntryRenderArgs = {
  t: ReturnType<typeof useTranslate>
  hostOptionById: ReadonlyMap<string, SidebarHostOption>
  list: Pick<
    ReturnType<typeof useBotSidebarList>,
    'folderOf' | 'permissions' | 'savedIds' | 'topCount' | 'elsewhere'
  >
  arrangedLength: number
  canReorder: boolean
  canDragFolders: boolean
  draggingId: string | null
  drag: ReturnType<typeof useBotSidebarReorder>
  renameProps: ReturnType<typeof useBotSidebarRename>['renameProps']
  focusRequest: ReturnType<typeof useBotSidebarSearch>['focusRequest']
  keyboardPreview: ReturnType<typeof useBotsActiveHome>['keyboardPreview']
  activeGroupId: string | null | undefined
  isActiveHome: ReturnType<typeof useBotsActiveHome>['isActiveHome']
  onOpenBot: () => void
  tabScoped: boolean
  onShortcutWorkersChange: React.ComponentProps<BotEntryComponent>['onShortcutWorkersChange']
  selectionForEntry: ReturnType<typeof useBotSidebarSelection>['selectionForEntry']
  recoveryEnabled: boolean
  deleteGroup: ReturnType<typeof useBotGroupDelete>
  onReview: ReturnType<typeof useReviewFolder>
  reviewBot: (bot: Bot) => void
  onManageGroupMembers: (group: BotGroup) => void
  allBots: readonly Bot[]
  EagerEntry?: React.ComponentType<React.ComponentProps<BotEntryComponent>>
  BotEntry: Pick<PreloadableLazyComponent<BotEntryComponent>, 'isLoaded' | 'WithFallback'>
}

/** Renders one host heading or one bot/folder row inside its tinted host card. */
export function renderBotHostDisplayEntry<E extends BotHostEntryBase>(
  displayRow: BotHostDisplayRow<E>,
  fallback: React.ReactNode,
  previewRef: React.RefCallback<HTMLDivElement> | undefined,
  args: BotHostEntryRenderArgs
): React.ReactNode {
  const { t, hostOptionById } = args
  if (displayRow.kind === 'host-header') {
    const hostOption = displayRow.hostId ? hostOptionById.get(displayRow.hostId) : undefined
    const label = displayRow.hostId
      ? hostOption
        ? translateHostDisplayLabel(hostOption, t)
        : displayRow.hostId
      : t('hostGroups.unknownHost', 'Other hosts')
    const detailInfo = hostOption ? getHostHeaderDetail(hostOption, t) : null
    const detail = displayRow.hostId
      ? (detailInfo?.text ??
        (hostOption && hostOption.kind !== 'local'
          ? translateExecutionHostDetail(hostOption.detail, t)
          : null))
      : t('hostGroups.unknownHostDetail', 'No host information')
    return (
      <BotHostHeaderRow
        row={displayRow}
        label={label}
        detail={detail}
        detailIsWarning={detailInfo?.isWarning}
        onToggle={() =>
          appStoreActions.toggleCollapsedGroup(botHostGroupCollapseKey(displayRow.hostGroupId))
        }
      />
    )
  }
  const {
    list,
    arrangedLength,
    canReorder,
    canDragFolders,
    draggingId,
    drag,
    renameProps,
    focusRequest,
    keyboardPreview,
    activeGroupId,
    isActiveHome,
    onOpenBot,
    tabScoped,
    onShortcutWorkersChange,
    selectionForEntry,
    recoveryEnabled,
    deleteGroup,
    onReview,
    reviewBot,
    onManageGroupMembers,
    allBots,
    EagerEntry,
    BotEntry
  } = args
  const entry = displayRow.entry as unknown as
    | BotSidebarSelectionEntry
    | FolderRow<BotSidebarSelectionEntry>
  const index = displayRow.sourceIndex
  const onPointerDown = (event: React.PointerEvent<HTMLElement>) =>
    drag.onHandlePointerDown(event, entry.id)
  let child: React.ReactNode
  if (entry.kind === 'folder') {
    child = (
      <BotFolderRow
        row={entry}
        mixedHosts={displayRow.mixedHosts}
        permissions={list.permissions}
        onReview={onReview}
        filtered={entry.folder.keys.some((key) => list.savedIds.has(key))}
        showFilterHint={arrangedLength > 0}
        dragging={draggingId === entry.id}
        onPointerDown={canDragFolders ? onPointerDown : undefined}
      />
    )
  } else {
    const rowRef = focusRequest?.refFor(entry.id) ?? previewRef
    const dragIndex = canReorder ? index - list.topCount : undefined
    const rename = renameProps(entry.id)
    const folder = list.folderOf(entry.id)
    const wrap = (node: React.ReactNode) =>
      folder ? (
        <div data-bot-parent-folder={folder.id} className="pl-3">
          {node}
        </div>
      ) : (
        node
      )
    if (entry.kind === 'group') {
      child = wrap(
        <BotSidebarDragFrame id={entry.id} dragIndex={dragIndex} rowRef={rowRef}>
          <BotGroupRow
            group={entry.group}
            home={entry.home}
            members={botGroupMemberBots(entry.group, allBots)}
            isActive={!keyboardPreview && activeGroupId === entry.group.id}
            onOpen={onOpenBot}
            onManageMembers={() => onManageGroupMembers(entry.group)}
            onDelete={() => void deleteGroup(entry.group)}
            dragHandle={canReorder}
            {...rename}
            selection={selectionForEntry(entry)}
          />
        </BotSidebarDragFrame>
      )
    } else {
      const props = {
        bot: entry.bot,
        asks: list.permissions.get(botRefKey(entry.bot))?.length ?? 0,
        elsewhere: list.elsewhere.get(entry.id),
        home: entry.home,
        rowRef,
        isActive: isActiveHome(entry.bot, entry.home.id),
        isPreviewed: keyboardPreview?.botEntryKey === entry.id,
        onOpen: onOpenBot,
        dragIndex,
        alwaysExpanded: tabScoped,
        ignoreSleepingWorkers: tabScoped,
        onShortcutWorkersChange,
        onReview: reviewBot,
        ...rename,
        selection: selectionForEntry(entry)
      }
      if (EagerEntry) {
        child = wrap(<EagerEntry {...props} />)
      } else if (!recoveryEnabled && !BotEntry.isLoaded()) {
        child = fallback
      } else {
        child = wrap(
          <BotEntry.WithFallback fallback={fallback} recoveryEnabled={recoveryEnabled} {...props} />
        )
      }
    }
  }
  return (
    <div
      className="bot-host-card-segment"
      data-host-tone={displayRow.tone}
      data-bot-host-card="entry"
      data-bot-host-card-position={displayRow.cardPosition}
      data-bot-host-entry={displayRow.hostGroupId}
    >
      {child}
    </div>
  )
}
