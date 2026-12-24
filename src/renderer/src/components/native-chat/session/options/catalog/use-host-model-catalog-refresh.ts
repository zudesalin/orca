import {
  useCallback,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from 'react'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'

export function useHostModelCatalogRefresh(
  target: RuntimeClientTarget,
  onRefresh: () => void
): {
  manualRefresh: MutableRefObject<boolean>
  refreshing: boolean
  setRefreshing: Dispatch<SetStateAction<boolean>>
  supportsRelist: boolean
  refreshModelCatalog: () => void
} {
  const manualRefresh = useRef(false)
  const [refreshing, setRefreshing] = useState(false)
  const supportsRelist =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_MODEL_CATALOG_RELIST_RUNTIME_CAPABILITY
    ) === 'supported'
  const refreshModelCatalog = useCallback(() => {
    if (!supportsRelist) {
      return
    }
    manualRefresh.current = true
    setRefreshing(true)
    onRefresh()
  }, [supportsRelist, onRefresh])
  return { manualRefresh, refreshing, setRefreshing, supportsRelist, refreshModelCatalog }
}
