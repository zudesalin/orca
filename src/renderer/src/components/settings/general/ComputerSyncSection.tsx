import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Loader2, RefreshCw } from 'lucide-react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { ComputerSyncStatus } from '../../../../../shared/computer-sync/computer-sync-protocol'
import { Button } from '@/components/ui/button'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { matchesSettingsSearch } from '../search/settings-search'
import { getGeneralComputerSyncSearchEntries } from './general-computer-sync-search'
import { ComputerSyncChatViewer } from './ComputerSyncChatViewer'

const STATUS_POLL_MS = 3_000

function formatTimestamp(value: number | undefined): string {
  if (value === undefined) {
    return '—'
  }
  try {
    return uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value))
  } catch {
    return new Date(value).toISOString()
  }
}

export function ComputerSyncSection({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const query = useAppStoreKey('settingsSearchQuery')
  const enabled = settings.crossComputerSyncEnabled === true
  const entries = getGeneralComputerSyncSearchEntries()
  const mountedRef = useRef(true)
  const [status, setStatus] = useState<ComputerSyncStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await callRuntimeRpc<ComputerSyncStatus>(
        { kind: 'local' },
        'computerSync.status',
        null
      )
      if (!mountedRef.current) {
        return
      }
      setStatus(next)
      setError(null)
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void refresh()
    const timer = window.setInterval(() => {
      void refresh()
    }, STATUS_POLL_MS)
    return () => {
      mountedRef.current = false
      window.clearInterval(timer)
    }
  }, [refresh])

  const toggle = (checked: boolean): void => {
    updateSettings({ crossComputerSyncEnabled: checked })
    window.setTimeout(() => {
      void refresh()
    }, 400)
  }

  const syncNow = async (): Promise<void> => {
    setBusy(true)
    try {
      const next = await callRuntimeRpc<ComputerSyncStatus>(
        { kind: 'local' },
        'computerSync.syncNow',
        null
      )
      if (!mountedRef.current) {
        return
      }
      setStatus(next)
      setError(null)
    } catch (cause) {
      if (!mountedRef.current) {
        return
      }
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mountedRef.current) {
        setBusy(false)
      }
    }
  }

  if (!matchesSettingsSearch(query, entries.sync)) {
    return null
  }

  const deviceLabel =
    [status?.deviceName, status?.deviceId ? `(${status.deviceId.slice(0, 8)})` : null]
      .filter(Boolean)
      .join(' ') || '—'
  const busyNow = busy || status?.syncing === true

  return (
    <SettingsGroup
      id="general-cross-computer-sync"
      title={entries.sync.title}
      description={entries.sync.description}
    >
      <SearchableSetting
        id={entries.sync.id}
        title={entries.sync.title}
        description={entries.sync.description}
        keywords={entries.sync.keywords}
      >
        <SettingsSwitchRow
          label={t('settings.general.computerSync.title', 'Cross-computer sync')}
          description={t(
            'settings.general.computerSync.switchDescription',
            'Changes made on either paired computer merge on the other. Off by default.'
          )}
          checked={enabled}
          onChange={toggle}
          setting="crossComputerSyncEnabled"
        />
      </SearchableSetting>
      {enabled ? (
        <div className="space-y-3 border-t border-border py-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 space-y-1 text-muted-foreground">
              <div>
                {t('settings.general.computerSync.thisComputer', 'This computer')}:{' '}
                <span className="text-foreground">{deviceLabel}</span>
              </div>
              <div>
                {t('settings.general.computerSync.lastSync', 'Last sync')}:{' '}
                <span className="text-foreground">{formatTimestamp(status?.lastSyncAt)}</span>
              </div>
              {status?.lastServedAt !== undefined ? (
                <div>
                  {t('settings.general.computerSync.lastReceived', 'Last received from a computer')}
                  :{' '}
                  <span className="text-foreground">
                    {status.lastServedPeerName ??
                      t('settings.general.computerSync.pairedComputer', 'Paired computer')}{' '}
                    · {formatTimestamp(status.lastServedAt)}
                  </span>
                </div>
              ) : null}
              {status && (status.recordCount ?? 0) > 0 ? (
                <div>
                  {t('settings.general.computerSync.records', 'Synced records')}:{' '}
                  <span className="text-foreground">{status.recordCount}</span>
                  {(status.pendingApply ?? 0) > 0
                    ? ` · ${t('settings.general.computerSync.pending', 'pending write')}: ${status.pendingApply}`
                    : ''}
                  {(status.unmappedCount ?? 0) > 0
                    ? ` · ${t('settings.general.computerSync.unmapped', 'waiting for local data')}: ${status.unmappedCount}`
                    : ''}
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1.5"
              onClick={() => void syncNow()}
              disabled={busyNow}
            >
              {busyNow ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {t('settings.general.computerSync.syncNow', 'Sync now')}
            </Button>
          </div>
          {(error ?? status?.lastError) ? (
            <p className="break-words text-destructive">{error ?? status?.lastError}</p>
          ) : null}
          {status && status.peers.length > 0 ? (
            <ul className="space-y-1">
              {status.peers.map((peer) => (
                <li
                  key={peer.environmentId}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
                >
                  <span className="text-foreground">{peer.name}</span>
                  <span className="text-muted-foreground">
                    {peer.lastError ? (
                      <span className="text-destructive">{peer.lastError}</span>
                    ) : peer.lastSuccessAt !== undefined ? (
                      `${t('settings.general.computerSync.peerSynced', 'Synced')} ${formatTimestamp(peer.lastSuccessAt)}`
                    ) : (
                      t('settings.general.computerSync.peerWaiting', 'Waiting for first sync')
                    )}
                  </span>
                </li>
              ))}
            </ul>
          ) : status ? (
            <p className="text-muted-foreground">
              {t(
                'settings.general.computerSync.noOutboundPeers',
                'No paired Orca server to pull from yet. A paired computer that connects here syncs through this computer’s server.'
              )}
            </p>
          ) : null}
          {status && status.recentLog.length > 0 ? (
            <details className="group">
              <summary className="cursor-pointer select-none text-muted-foreground">
                {t('settings.general.computerSync.log', 'Recent sync activity')}
              </summary>
              <pre className="mt-2 max-h-40 overflow-auto scrollbar-sleek whitespace-pre-wrap break-words rounded-md border border-border bg-muted/30 p-2 font-mono text-2xs text-muted-foreground">
                {status.recentLog.slice(-10).join('\n')}
              </pre>
            </details>
          ) : null}
        </div>
      ) : null}
      <ComputerSyncChatViewer
        refreshKey={`${status?.recordCount ?? 0}:${status?.lastSyncAt ?? 0}`}
      />
    </SettingsGroup>
  )
}
