import { useAppStoreEntry, useAppStoreFields } from '@/store/use-app-store-keys'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'
import type { TabGroupLayoutNode } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { WorkspaceTabDragLayer } from '../../tab-group/WorkspaceTabDragLayer'
import { TabGroupSplitNodeTree } from '../../tab-group/TabGroupSplitNodeTree'
import { useActivityTerminalPortals } from '../../activity/terminal-portal/activity-terminal-portal'
import { WorkspacePaneOverlayLayers } from './WorkspacePaneOverlayLayers'

/** Renders a worker workspace inline as a tab in its home workspace's main area. */
export function EmbeddedWorktreeTabSurface({
  targetWorkspaceId,
  isVisible
}: {
  targetWorkspaceId: string
  isVisible: boolean
}): React.JSX.Element | null {
  const layoutEntry = useAppStoreEntry('layoutByWorktree', targetWorkspaceId)
  const groups = useAppStoreEntry('groupsByWorktree', targetWorkspaceId)
  const activeGroupId = useAppStoreEntry('activeGroupIdByWorktree', targetWorkspaceId)
  // Why a store selector: the surface only needs the path; the target workspace may be a folder workspace.
  const worktreePath = useAppStoreFields(
    [
      'worktreesByRepo',
      'folderWorkspaces',
      'repos',
      'projectGroups',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId'
    ],
    (state) => selectKnownWorktreeById(state, targetWorkspaceId)?.path ?? null
  )
  const activityTerminalPortals = useActivityTerminalPortals(true)
  const fallbackGroupId = activeGroupId ?? groups?.[0]?.id
  const layout: TabGroupLayoutNode | undefined =
    layoutEntry ?? (fallbackGroupId ? { type: 'leaf', groupId: fallbackGroupId } : undefined)
  if (!layout || !worktreePath) {
    return null
  }
  return (
    <div
      className="absolute inset-0 flex overflow-hidden"
      data-embedded-workspace-surface-id={targetWorkspaceId}
    >
      <div className="relative flex flex-1 min-w-0 min-h-0 overflow-hidden">
        <WorkspaceTabDragLayer worktreeId={targetWorkspaceId} enabled={isVisible}>
          {({ isTabDragActive, hoveredTabInsertion, setDragRootNode }) => (
            <div
              ref={setDragRootNode}
              className="tab-group-canvas flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden workspace-sidebar-seam"
            >
              <div className="flex flex-1 min-w-0 min-h-0 overflow-hidden">
                <TabGroupSplitNodeTree
                  layout={layout}
                  worktreeId={targetWorkspaceId}
                  focusedGroupId={activeGroupId}
                  isWorktreeActive={isVisible}
                  isTabDragActive={isTabDragActive}
                  hoveredTabInsertion={hoveredTabInsertion}
                  reservedTopRightWidth={0}
                />
              </div>
            </div>
          )}
        </WorkspaceTabDragLayer>
        <WorkspacePaneOverlayLayers
          worktreeId={targetWorkspaceId}
          worktreePath={worktreePath}
          isVisible={isVisible}
          shouldMeasureHiddenWorktree={false}
          shouldColdParkTerminalPanes={false}
          isForceParked={false}
          activityTerminalPortals={activityTerminalPortals}
          backgroundMountTabIds={null}
          activationDeferredMountTabIds={null}
          surfaceReleased={false}
          mountRetainedBrowserOverlay={isVisible}
          mountEmulatorOverlay={isVisible}
          ownsNativeChatToggleShortcut={false}
          useWindowChatSurface={false}
        />
      </div>
    </div>
  )
}
