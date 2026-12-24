import React, { useMemo } from 'react'
import { HostGroupTabs, type HostGroupTabItem } from '@/components/sidebar/HostGroupTabs'
import { useSidebarHostScopeOptions } from '@/components/sidebar/worktree-list/controls/use-sidebar-host-scope-options'
import { getHostHeaderDetail } from '@/components/sidebar/worktree-list/rows/host-header-detail'
import {
  translateExecutionHostDetail,
  translateHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-label'
import { useTranslate } from '@/i18n/use-translate'
import {
  botHostGroupIdsFromEntries,
  type BotHostEntryBase
} from '../../../../shared/bots/bot-host-groups'
import { hostGroupTone } from '../../../../shared/sidebar-list/hosts/host-group-tone'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** Host filter tabs above the Bots list: All plus every host with a bot. */
export function BotHostTabs({
  entries,
  selectedHostId,
  onSelect
}: {
  entries: readonly BotHostEntryBase[]
  selectedHostId: ExecutionHostId | null
  onSelect: (hostId: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const { hostOptions } = useSidebarHostScopeOptions()
  const hostOptionById = useMemo(
    () => new Map(hostOptions.map((host) => [host.id, host])),
    [hostOptions]
  )
  const hostTabIds = useMemo(() => {
    const ids = botHostGroupIdsFromEntries(entries)
    if (selectedHostId && !ids.includes(selectedHostId)) {
      ids.push(selectedHostId)
    }
    return ids
  }, [entries, selectedHostId])
  const items = useMemo<HostGroupTabItem[]>(
    () => [
      { id: null, label: t('hostGroups.all', 'All') },
      ...hostTabIds.map((hostId) => {
        const hostOption = hostOptionById.get(hostId)
        const detail = hostOption ? getHostHeaderDetail(hostOption, t) : null
        return {
          id: hostId,
          label: hostOption ? translateHostDisplayLabel(hostOption, t) : hostId,
          detail:
            detail?.text ??
            (hostOption && hostOption.kind !== 'local'
              ? translateExecutionHostDetail(hostOption.detail, t)
              : undefined),
          tone: hostGroupTone(hostId)
        }
      })
    ],
    [hostOptionById, hostTabIds, t]
  )
  if (hostTabIds.length <= 1 && selectedHostId === null) {
    return null
  }
  return (
    <div className="px-2">
      <HostGroupTabs
        items={items}
        selectedId={selectedHostId}
        onSelect={onSelect}
        ariaLabel={t('hostGroups.filterByHost', 'Filter by host')}
      />
    </div>
  )
}
