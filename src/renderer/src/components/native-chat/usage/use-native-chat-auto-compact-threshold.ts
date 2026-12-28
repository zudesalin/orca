import { useCallback, useMemo } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { clampNativeChatAutoCompactThresholdPercent } from '../../../../../shared/native-chat/native-chat-auto-compact'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useHostSetting } from '@/components/settings/host-scope/use-host-setting'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatAutoCompactControl } from './native-chat-auto-compact-control'

/** Reads and writes the threshold on the host that runs this chat, so main and work chats share it. */
export function useNativeChatAutoCompactThreshold(
  structuredTransport: NativeChatStructuredComposerTransport | undefined
): NativeChatAutoCompactControl {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const environmentId = structuredTransport?.runtimeEnvironmentId ?? null
  const owner = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const { setting, readOnly, update } = useHostSetting({
    owner,
    settingKey: 'nativeChatAutoCompactThresholdPercent',
    localSettings: settings ?? {},
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: t(
      'components.native-chat.contextUsage.autoCompactUpdateFailed',
      "Couldn't update auto-compact. Try again."
    )
  })
  const supported =
    structuredTransport !== undefined &&
    structuredTransport.sessionPending !== true &&
    structuredTransport.conversationCommands?.includes('compact') === true
  const write = useCallback(
    (thresholdPercent: number) =>
      update(clampNativeChatAutoCompactThresholdPercent(thresholdPercent)),
    [update]
  )
  return useMemo<NativeChatAutoCompactControl>(
    () => ({
      thresholdPercent: setting.state === 'ready' ? setting.value : 0,
      state: setting.state,
      readOnly,
      supported,
      update: write
    }),
    [readOnly, setting, supported, write]
  )
}
