import { useCallback, useMemo } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { clampNativeChatContextWindowTokens } from '#shared/native-chat/native-chat-context-window'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { useHostSetting } from '@/components/settings/host-scope/use-host-setting'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import type { NativeChatContextWindowControl } from './native-chat-context-window-control'

/** Reads and writes the context-window override on the host that runs this chat, so main and work chats share it. */
export function useNativeChatContextWindow(
  structuredTransport: NativeChatStructuredComposerTransport | undefined
): NativeChatContextWindowControl {
  const t = useTranslate()
  const settings = useAppStoreKey('settings')
  const environmentId = structuredTransport?.runtimeEnvironmentId ?? null
  const owner = useMemo<RuntimeClientTarget>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const { setting, readOnly, update } = useHostSetting({
    owner,
    settingKey: 'nativeChatContextWindowSize',
    localSettings: settings ?? {},
    updateLocalSettings: appStoreActions.updateSettingsOrThrow,
    updateFailedMessage: t(
      'components.native-chat.contextUsage.contextWindowUpdateFailed',
      "Couldn't update context size. Try again."
    )
  })
  const write = useCallback(
    async (tokens: number) => {
      await update(clampNativeChatContextWindowTokens(tokens))
    },
    [update]
  )
  const modelWindowTokens = structuredTransport?.contextUsage?.windowTokens ?? null
  return useMemo<NativeChatContextWindowControl>(
    () => ({
      overrideTokens: setting.state === 'ready' ? setting.value : 0,
      modelWindowTokens,
      state: setting.state,
      readOnly,
      update: write
    }),
    [modelWindowTokens, readOnly, setting, write]
  )
}
