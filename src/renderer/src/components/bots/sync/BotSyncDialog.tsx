import { useEffect, useId, useState } from 'react'
import { Monitor, ShieldCheck, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { CarriedBotAvatar, BotAvatar } from '../avatars/BotAvatar'
import { BotPickRow } from '../groups/BotPickList'
import type {
  BotSyncHost,
  BotSyncHostsResult,
  BotSyncPushResult,
  BotSyncRequest,
  BotSyncScopes
} from '../../../../../shared/computer-sync/bot-sync-protocol'
import {
  defaultTargetKey,
  hasAnyScope,
  resolveTarget,
  targetOptions
} from './bot-sync-dialog-utils'
import { ScopeRow, TargetSummary } from './BotSyncDialogParts'
import { BotSyncPreviewStep, BotSyncResultStep } from './BotSyncSteps'
import {
  botSyncErrorMessage,
  listBotSyncHosts,
  previewBotSync,
  pushBotSync
} from './bot-sync-client'

type BotSyncStep = 'setup' | 'preview' | 'result'

export type BotSyncDialogProps = {
  bot: Bot
  onClose: () => void
  loadHosts?: () => Promise<BotSyncHostsResult>
  preview?: (request: BotSyncRequest) => Promise<BotSyncPushResult>
  push?: (request: BotSyncRequest) => Promise<BotSyncPushResult>
}

export function BotSyncDialog({
  bot,
  onClose,
  loadHosts = listBotSyncHosts,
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
    items: false
  })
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
  const resolvedTarget = selectedHost ? resolveTarget(selectedHost, targetKey, bot) : null
  const scopesChosen = hasAnyScope(scopes)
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
    return {
      sourceBotId: bot.id,
      environmentId: selectedHost.environmentId,
      targetBotId: resolvedTarget.botId,
      createIfMissing: resolvedTarget.createIfMissing,
      scopes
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
          <>
            <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
              <ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
              <span>
                {t(
                  'bots.sync.appendOnlyNotice',
                  'Append-only: existing sessions, messages, files, settings, and items on the target computer are never overwritten or deleted.'
                )}
              </span>
            </p>

            <div className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium text-muted-foreground">
                {t('bots.sync.hosts.label', 'Target computer')}
              </h3>
              {hostsError !== null ? (
                <DialogError
                  onRetry={() => setReloadToken((token) => token + 1)}
                  retryLabel={t('bots.sync.hosts.retry', 'Try again')}
                >
                  {botSyncErrorMessage(t, hostsError)}
                </DialogError>
              ) : hosts === null ? (
                <p className="px-2 py-1 text-sm text-muted-foreground">
                  {t('bots.sync.hosts.loading', 'Looking for paired computers…')}
                </p>
              ) : hosts.length === 0 ? (
                <p className="px-2 py-1 text-sm text-muted-foreground">
                  {t(
                    'bots.sync.hosts.empty',
                    'No paired computers yet. Pair another computer first.'
                  )}
                </p>
              ) : (
                <RadioGroup
                  aria-label={t('bots.sync.hosts.label', 'Target computer')}
                  layout="rows"
                  value={selectedHostId ?? ''}
                  onValueChange={(next) => {
                    const host = hosts.find((entry) => entry.environmentId === next)
                    if (host) {
                      selectHost(host)
                    }
                  }}
                >
                  {hosts.map((host) => (
                    <RadioGroupItemSlot key={host.environmentId} value={host.environmentId}>
                      <BotPickRow
                        data-bot-sync-host={host.environmentId}
                        picture={
                          <span className="flex size-7 items-center justify-center rounded-md border border-border bg-muted/40">
                            <Monitor className="size-4 text-muted-foreground" aria-hidden />
                          </span>
                        }
                        name={host.name}
                        detail={host.environmentId}
                        on={host.environmentId === selectedHostId}
                        pop={host.environmentId === selectedHostId}
                        trailing={
                          <span
                            className={cn(
                              'shrink-0 text-xs',
                              host.online ? 'text-status-success' : 'text-muted-foreground'
                            )}
                          >
                            {host.online
                              ? t('bots.sync.hosts.online', 'Online')
                              : t('bots.sync.hosts.offline', 'Offline')}
                          </span>
                        }
                      />
                    </RadioGroupItemSlot>
                  ))}
                </RadioGroup>
              )}
            </div>

            {selectedHost ? (
              <div className="flex flex-col gap-1.5">
                <h3 className="text-xs font-medium text-muted-foreground">
                  {t('bots.sync.target.label', 'Target bot')}
                </h3>
                {!selectedHost.online ? (
                  <p className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs leading-5 text-muted-foreground">
                    <WifiOff className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                    <span>
                      {t(
                        'bots.sync.target.offline',
                        'This computer is offline. Connect it and pair Orca before syncing.'
                      )}
                    </span>
                  </p>
                ) : (
                  <>
                    <RadioGroup
                      aria-label={t('bots.sync.target.label', 'Target bot')}
                      layout="rows"
                      value={targetKey ?? ''}
                      onValueChange={(next) => {
                        setTargetKey(next)
                        setError(null)
                      }}
                    >
                      {targetOptions(selectedHost, bot).map((option) => (
                        <RadioGroupItemSlot key={option.key} value={option.key}>
                          <BotPickRow
                            data-bot-sync-target={option.key}
                            picture={
                              option.kind === 'create' ? (
                                <span className="flex size-7 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground">
                                  +
                                </span>
                              ) : (
                                <CarriedBotAvatar
                                  name={option.botName}
                                  avatar={null}
                                  className="size-7 rounded-md text-sm"
                                />
                              )
                            }
                            name={
                              option.kind === 'create'
                                ? t('bots.sync.target.create', 'Create new bot “{{name}}”', {
                                    name: option.botName
                                  })
                                : option.botName
                            }
                            detail={
                              option.kind === 'create'
                                ? `${option.botId} · ${t('bots.sync.target.createHint', 'Creates the bot if it is missing.')}`
                                : `${option.botId} · ${
                                    option.kind === 'same'
                                      ? t(
                                          'bots.sync.target.sameIdHint',
                                          'Matches the source bot by ID.'
                                        )
                                      : t(
                                          'bots.sync.target.existingHint',
                                          'Only missing content is added to this existing bot.'
                                        )
                                  }`
                            }
                            on={option.key === targetKey}
                            pop={option.key === targetKey}
                            trailing={
                              option.kind === 'same' ? (
                                <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                  {t('bots.sync.target.sameId', 'Same ID')}
                                </span>
                              ) : null
                            }
                          />
                        </RadioGroupItemSlot>
                      ))}
                    </RadioGroup>
                    {resolvedTarget ? (
                      <TargetSummary hostName={selectedHost.name} target={resolvedTarget} />
                    ) : null}
                  </>
                )}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <h3 className="text-xs font-medium text-muted-foreground">
                {t('bots.sync.scopes.label', 'What to sync')}
              </h3>
              <div className="flex flex-col gap-1.5">
                <ScopeRow
                  id={`${scopeIdPrefix}-conversations`}
                  checked={scopes.conversations}
                  onChange={(next) => setScope('conversations', next)}
                  title={t('bots.sync.scopes.conversations', 'Conversations')}
                  hint={t(
                    'bots.sync.scopes.conversationsHint',
                    'Sessions and messages. Missing sessions are created and missing messages are appended in order.'
                  )}
                />
                <ScopeRow
                  id={`${scopeIdPrefix}-bot-config`}
                  checked={scopes.botConfig}
                  onChange={(next) => setScope('botConfig', next)}
                  title={t('bots.sync.scopes.botConfig', 'Bot settings and memory')}
                  hint={t(
                    'bots.sync.scopes.botConfigHint',
                    'SOUL.md, MEMORY.md, memory files, and bot settings. Missing files and keys are added; existing ones are skipped.'
                  )}
                />
                <ScopeRow
                  id={`${scopeIdPrefix}-items`}
                  checked={scopes.items}
                  onChange={(next) => setScope('items', next)}
                  title={t('bots.sync.scopes.items', 'Items')}
                  hint={t(
                    'bots.sync.scopes.itemsHint',
                    'Items and activity records. Missing items are added; existing ones are skipped.'
                  )}
                />
              </div>
              {!scopesChosen ? (
                <p className="text-xs text-muted-foreground">
                  {t('bots.sync.scopes.required', 'Choose at least one type of content to sync.')}
                </p>
              ) : null}
            </div>

            {error !== null ? <DialogError>{botSyncErrorMessage(t, error)}</DialogError> : null}
            <DialogFooter>
              <DialogCancel disabled={busy !== null}>
                {t('bots.sync.actions.cancel', 'Cancel')}
              </DialogCancel>
              <Button
                type="button"
                data-bot-sync-preview=""
                disabled={!canPreview}
                onClick={() => void handlePreview()}
              >
                {busy === 'preview'
                  ? t('bots.sync.actions.previewing', 'Checking…')
                  : t('bots.sync.actions.preview', 'Preview')}
              </Button>
            </DialogFooter>
          </>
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
