// Calls the WeCom preload bridge and folds a missing bridge or rejected invoke into one result.
import type { WecomDraftsResult } from '../../../../shared/wecom/wecom-drafts-contract'
import { WECOM_COPY } from './wecom-copy'

function isWecomDraftsResult<T>(value: unknown): value is WecomDraftsResult<T> {
  return typeof value === 'object' && value !== null && 'ok' in value
}

export async function callWecomBridge<T>(
  request: () => Promise<WecomDraftsResult<T>>
): Promise<WecomDraftsResult<T>> {
  try {
    const result: unknown = await request()
    if (isWecomDraftsResult<T>(result)) {
      return result
    }
  } catch {
    // Falls through: a rejected invoke and a client without this bridge read the same to the owner.
  }
  return { ok: false, code: 'unreachable', error: WECOM_COPY.bridgeUnavailable }
}

export function withoutKey<V>(record: Record<string, V>, key: string): Record<string, V> {
  const { [key]: _removed, ...rest } = record
  return rest
}
