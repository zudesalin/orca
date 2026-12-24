import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export function useManagedModelCatalogAccountKey(
  agent: AgentType,
  enabled: boolean,
  target: RuntimeClientTarget
): string {
  return useAppStoreKey('settings', (fieldValue) => {
    const settings = enabled && target.kind === 'local' ? fieldValue : null
    if (!settings || (agent !== 'claude' && agent !== 'codex')) {
      return ''
    }
    const id =
      agent === 'claude'
        ? (settings.activeClaudeManagedAccountIdsByRuntime?.host ??
          settings.activeClaudeManagedAccountId ??
          null)
        : (settings.activeCodexManagedAccountIdsByRuntime?.host ??
          settings.activeCodexManagedAccountId ??
          null)
    const accounts =
      agent === 'claude' ? settings.claudeManagedAccounts : settings.codexManagedAccounts
    const active = id ? accounts?.find((entry) => entry.id === id) : undefined
    return `${id ?? ''}:${active?.lastAuthenticatedAt ?? ''}`
  })
}
