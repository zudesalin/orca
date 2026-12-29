import { Monitor, ShieldCheck, WifiOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { RadioGroup, RadioGroupItemSlot } from '@/components/ui/radio-group'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import type {
  BotSyncHost,
  BotSyncScopes,
  BotSyncTargetDirInfo
} from '../../../../../shared/computer-sync/bot-sync-protocol'
import { CarriedBotAvatar } from '../avatars/BotAvatar'
import { BotPickRow } from '../groups/BotPickList'
import { botSyncErrorMessage } from './bot-sync-client'
import { targetOptions, type ResolvedTarget } from './bot-sync-dialog-utils'
import { ScopeRow, TargetSummary } from './BotSyncDialogParts'

type BotSyncSetupStepProps = {
  bot: Bot
  scopeIdPrefix: string
  hosts: readonly BotSyncHost[] | null
  hostsError: unknown
  onRetryHosts: () => void
  selectedHostId: string | null
  selectedHost: BotSyncHost | null
  onSelectHost: (host: BotSyncHost) => void
  targetKey: string | null
  onTargetKeyChange: (value: string) => void
  resolvedTarget: ResolvedTarget | null
  targetDir: string
  onTargetDirChange: (value: string) => void
  targetDirInfo: BotSyncTargetDirInfo | null
  targetDirLoading: boolean
  scopes: BotSyncScopes
  onScopeChange: (key: keyof BotSyncScopes, next: boolean) => void
  scopesChosen: boolean
  error: unknown
  busy: 'preview' | 'push' | null
  canPreview: boolean
  onPreview: () => void
}

export function BotSyncSetupStep({
  bot,
  scopeIdPrefix,
  hosts,
  hostsError,
  onRetryHosts,
  selectedHostId,
  selectedHost,
  onSelectHost,
  targetKey,
  onTargetKeyChange,
  resolvedTarget,
  targetDir,
  onTargetDirChange,
  targetDirInfo,
  targetDirLoading,
  scopes,
  onScopeChange,
  scopesChosen,
  error,
  busy,
  canPreview,
  onPreview
}: BotSyncSetupStepProps): React.JSX.Element {
  const t = useTranslate()
  return (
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
          <DialogError onRetry={onRetryHosts} retryLabel={t('bots.sync.hosts.retry', 'Try again')}>
            {botSyncErrorMessage(t, hostsError)}
          </DialogError>
        ) : hosts === null ? (
          <p className="px-2 py-1 text-sm text-muted-foreground">
            {t('bots.sync.hosts.loading', 'Looking for paired computers…')}
          </p>
        ) : hosts.length === 0 ? (
          <p className="px-2 py-1 text-sm text-muted-foreground">
            {t('bots.sync.hosts.empty', 'No paired computers yet. Pair another computer first.')}
          </p>
        ) : (
          <RadioGroup
            aria-label={t('bots.sync.hosts.label', 'Target computer')}
            layout="rows"
            value={selectedHostId ?? ''}
            onValueChange={(next) => {
              const host = hosts.find((entry) => entry.environmentId === next)
              if (host) {
                onSelectHost(host)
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
                onValueChange={onTargetKeyChange}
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
                                ? t('bots.sync.target.sameIdHint', 'Matches the source bot by ID.')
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

      {selectedHost?.online && scopes.projects ? (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-xs font-medium text-muted-foreground">
            {t('bots.sync.targetDir.label', 'Target folder')}
          </h3>
          <Input
            variant="code"
            value={targetDir}
            disabled={busy !== null}
            onChange={(event) => onTargetDirChange(event.target.value)}
            placeholder={t('bots.sync.targetDir.placeholder', '/path/on/target/computer')}
            aria-label={t('bots.sync.targetDir.label', 'Target folder')}
            data-bot-sync-target-dir=""
          />
          <p className="text-xs leading-4 text-muted-foreground">
            {t(
              'bots.sync.targetDir.hint',
              'Projects and workspaces are copied into this folder on the target computer. Existing files are never overwritten.'
            )}
          </p>
          {targetDirLoading ? (
            <p className="text-xs leading-4 text-muted-foreground">
              {t('bots.sync.targetDir.loading', 'Loading the default folder…')}
            </p>
          ) : targetDirInfo?.rememberedDir && targetDir === targetDirInfo.rememberedDir ? (
            <p className="text-xs leading-4 text-muted-foreground">
              {t(
                'bots.sync.targetDir.rememberedHint',
                'Using the folder you chose last time. You can change it before syncing.'
              )}
            </p>
          ) : targetDirInfo?.defaultDir ? (
            <p className="text-xs leading-4 text-muted-foreground">
              {t('bots.sync.targetDir.defaultHint', 'Default folder: {{path}}', {
                path: targetDirInfo.defaultDir
              })}
            </p>
          ) : null}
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
            onChange={(next) => onScopeChange('conversations', next)}
            title={t('bots.sync.scopes.conversations', 'Conversations')}
            hint={t(
              'bots.sync.scopes.conversationsHint',
              'Sessions and messages. Missing sessions are created and missing messages are appended in order.'
            )}
          />
          <ScopeRow
            id={`${scopeIdPrefix}-bot-config`}
            checked={scopes.botConfig}
            onChange={(next) => onScopeChange('botConfig', next)}
            title={t('bots.sync.scopes.botConfig', 'Bot settings and memory')}
            hint={t(
              'bots.sync.scopes.botConfigHint',
              'SOUL.md, MEMORY.md, memory files, and bot settings. Missing files and keys are added; existing ones are skipped.'
            )}
          />
          <ScopeRow
            id={`${scopeIdPrefix}-projects`}
            checked={scopes.projects}
            onChange={(next) => onScopeChange('projects', next)}
            title={t('bots.sync.scopes.projects', 'Projects and workspaces')}
            hint={t(
              'bots.sync.scopes.projectsHint',
              'Project repositories and bot workspaces, including their files. Missing files are copied into the target folder; existing files are kept.'
            )}
          />
          <ScopeRow
            id={`${scopeIdPrefix}-items`}
            checked={scopes.items}
            onChange={(next) => onScopeChange('items', next)}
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
        <Button type="button" data-bot-sync-preview="" disabled={!canPreview} onClick={onPreview}>
          {busy === 'preview'
            ? t('bots.sync.actions.previewing', 'Checking…')
            : t('bots.sync.actions.preview', 'Preview')}
        </Button>
      </DialogFooter>
    </>
  )
}
