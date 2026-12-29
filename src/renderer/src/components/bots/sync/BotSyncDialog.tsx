import { useEffect, useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '../../../../../shared/bot-types'
import { BotAvatar } from '../avatars/BotAvatar'
import type {
  BotSyncHost,
  BotSyncHostsResult,
  BotSyncPushResult,
  BotSyncRequest,
  BotSyncScopes,
  BotSyncTargetDirInfo
} from '../../../../../shared/computer-sync/bot-sync-protocol'
import { defaultTargetKey, hasAnyScope, resolveTarget } from './bot-sync-dialog-utils'
import { BotSyncSetupStep } from './BotSyncSetupStep'
import { BotSyncPreviewStep, BotSyncResultStep } from './BotSyncSteps'
import {
  getBotSyncTargetInfo,
  listBotSyncHosts,
  previewBotSync,
  pushBotSync
} from './bot-sync-client'

type BotSyncStep = 'setup' | 'preview' | 'result'

export type BotSyncDialogProps = {
  bot: Bot
  onClose: () => void
  loadHosts?: () => Promise<BotSyncHostsResult>
  loadTargetInfo?: (environmentId: string) => Promise<BotSyncTargetDirInfo>
  preview?: (request: BotSyncRequest) => Promise<BotSyncPushResult>
  push?: (request: BotSyncRequest) => Promise<BotSyncPushResult>
}

export function BotSyncDialog({
  bot,
  onClose,
  loadHosts = listBotSyncHosts,
  loadTargetInfo = getBotSyncTargetInfo,
  preview = previewBotSync,
  push = pushBotSync
}: BotSyncDialogProps): React.JSX.Element {
  const t = useTranslate()
  const scopeIdPrefix = useId()
  const [hosts, setHosts] = useState<readonly BotSyncHost[] | null>(null)
  const [hostsError, setHostsError] = useState<unknown>(null)
  const [reloadToken, setReloadToken] = useState(0)
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null)
  const [targetKey, setTargetKey] = useState<string | null>(null)
  const [scopes, setScopes] = useState<BotSyncScopes>({
    conversations: true,
    botConfig: true,
    items: false,
    projects: true
  })
  const [targetDir, setTargetDir] = useState('')
  const [targetDirInfo, setTargetDirInfo] = useState<BotSyncTargetDirInfo | null>(null)
  const [targetDirLoading, setTargetDirLoading] = useState(false)
  const [step, setStep] = useState<BotSyncStep>('setup')
  const [busy, setBusy] = useState<'preview' | 'push' | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [result, setResult] = useState<BotSyncPushResult | null>(null)

  useEffect(() => {
    if (bot.hostId !== 'local') {
      setHosts([])
      return
    }
    let cancelled = false
    setHosts(null)
    setHostsError(null)
    loadHosts()
      .then((loaded) => {
        if (cancelled) {
          return
        }
        setHosts(loaded.hosts)
        const preferred = loaded.hosts.find((host) => host.online) ?? loaded.hosts[0] ?? null
        setSelectedHostId(preferred?.environmentId ?? null)
        setTargetKey(preferred ? defaultTargetKey(preferred, bot.id) : null)
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setHostsError(loadError)
        }
      })
    return () => {
      cancelled = true
    }
  }, [loadHosts, reloadToken, bot.id, bot.hostId])

  const selectedHost = hosts?.find((host) => host.environmentId === selectedHostId) ?? null
  const selectedEnvironmentId = selectedHost?.online ? selectedHost.environmentId : null
  const resolvedTarget = selectedHost ? resolveTarget(selectedHost, targetKey, bot) : null
  const scopesChosen = hasAnyScope(scopes)

  useEffect(() => {
    if (!selectedEnvironmentId) {
      return
    }
    let cancelled = false
    setTargetDirLoading(true)
    setTargetDirInfo(null)
    setTargetDir('')
    loadTargetInfo(selectedEnvironmentId)
      .then((info) => {
        if (cancelled) {
          return
        }
        setTargetDirInfo(info)
        setTargetDir(info.rememberedDir ?? info.defaultDir)
      })
      .catch(() => {
        if (!cancelled) {
          setTargetDirInfo(null)
        }
      })
      .finally(() => {
        if (!cancelled) {
          setTargetDirLoading(false)
        }
      })
    return () => {
      cancelled = true
    }
  }, [loadTargetInfo, selectedEnvironmentId])
  const canPreview =
    busy === null &&
    hosts !== null &&
    hostsError === null &&
    selectedHost !== null &&
    selectedHost.online &&
    resolvedTarget !== null &&
    scopesChosen

  const selectHost = (host: BotSyncHost): void => {
    setSelectedHostId(host.environmentId)
    setTargetKey(defaultTargetKey(host, bot.id))
    setError(null)
  }

  const setScope = (key: keyof BotSyncScopes, next: boolean): void => {
    setScopes((current) => ({ ...current, [key]: next }))
    setError(null)
  }

  const makeRequest = (): BotSyncRequest | null => {
    if (!selectedHost?.online || !resolvedTarget) {
      return null
    }
    const trimmedTargetDir = targetDir.trim()
    return {
      sourceBotId: bot.id,
      environmentId: selectedHost.environmentId,
      targetBotId: resolvedTarget.botId,
      createIfMissing: resolvedTarget.createIfMissing,
      scopes,
      ...(scopes.projects && trimmedTargetDir.length > 0 ? { targetDir: trimmedTargetDir } : {})
    }
  }

  const handlePreview = async (): Promise<void> => {
    const request = makeRequest()
    if (!request) {
      return
    }
    setBusy('preview')
    setError(null)
    try {
      setResult(await preview(request))
      setStep('preview')
    } catch (previewError) {
      setError(previewError)
    } finally {
      setBusy(null)
    }
  }

  const handleSync = async (): Promise<void> => {
    const request = makeRequest()
    if (!request) {
      return
    }
    setBusy('push')
    setError(null)
    try {
      setResult(await push(request))
      setStep('result')
    } catch (pushError) {
      setError(pushError)
    } finally {
      setBusy(null)
    }
  }

  const backToSetup = (): void => {
    setStep('setup')
    setError(null)
  }

  const notLocal = bot.hostId !== 'local'
  const hostName = selectedHost?.name ?? ''

  const title = notLocal
    ? t('bots.sync.title', 'Sync {{name}} to another computer', { name: bot.name })
    : step === 'setup'
      ? t('bots.sync.title', 'Sync {{name}} to another computer', { name: bot.name })
      : step === 'preview'
        ? t('bots.sync.preview.title', 'Review sync')
        : t('bots.sync.result.title', 'Sync complete')

  const description = notLocal
    ? t(
        'bots.sync.subtitle',
        'Adds only what is missing on the target computer. Existing content stays untouched.'
      )
    : step === 'setup'
      ? t(
          'bots.sync.subtitle',
          'Adds only what is missing on the target computer. Existing content stays untouched.'
        )
      : step === 'preview'
        ? t('bots.sync.preview.subtitle', 'Nothing changes until you confirm.')
        : result?.target.created
          ? t('bots.sync.result.created', 'Created {{name}} ({{id}}) on {{host}}.', {
              name: result.target.botName,
              id: result.target.botId,
              host: hostName
            })
          : t(
              'bots.sync.result.subtitle',
              'Only missing content was added to {{name}} on {{host}}.',
              {
                name: result?.target.botName ?? bot.name,
                host: hostName
              }
            )

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && busy === null) {
          onClose()
        }
      }}
    >
      <DialogContent
        size="list"
        busy={busy !== null}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto scrollbar-sleek"
      >
        <DialogHeader>
          <div className="flex items-center gap-3">
            <BotAvatar bot={bot} className="size-9 rounded-[9px] text-base" />
            <div className="min-w-0">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {notLocal ? (
          <>
            <DialogError>
              {t('bots.sync.errors.sourceBotNotLocal', 'Only bots on this computer can be synced.')}
            </DialogError>
            <DialogFooter>
              <Button type="button" onClick={onClose}>
                {t('bots.sync.actions.done', 'Done')}
              </Button>
            </DialogFooter>
          </>
        ) : step === 'setup' ? (
          <BotSyncSetupStep
            bot={bot}
            scopeIdPrefix={scopeIdPrefix}
            hosts={hosts}
            hostsError={hostsError}
            onRetryHosts={() => setReloadToken((token) => token + 1)}
            selectedHostId={selectedHostId}
            selectedHost={selectedHost}
            onSelectHost={selectHost}
            targetKey={targetKey}
            onTargetKeyChange={(next) => {
              setTargetKey(next)
              setError(null)
            }}
            resolvedTarget={resolvedTarget}
            targetDir={targetDir}
            onTargetDirChange={(value) => {
              setTargetDir(value)
              setError(null)
            }}
            targetDirInfo={targetDirInfo}
            targetDirLoading={targetDirLoading}
            scopes={scopes}
            onScopeChange={setScope}
            scopesChosen={scopesChosen}
            error={error}
            busy={busy}
            canPreview={canPreview}
            onPreview={() => void handlePreview()}
          />
        ) : step === 'preview' && result !== null ? (
          <BotSyncPreviewStep
            hostName={hostName}
            target={resolvedTarget}
            result={result}
            error={error}
            syncing={busy === 'push'}
            onBack={backToSetup}
            onSync={() => void handleSync()}
            onClose={onClose}
          />
        ) : result !== null ? (
          <BotSyncResultStep result={result} onClose={onClose} />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
