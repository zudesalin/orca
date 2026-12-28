/** Host-wide context-window override as the context-usage card reads and writes it. */
export type NativeChatContextWindowControl = {
  /** 0 follows the model's own window. */
  overrideTokens: number
  /** The model or provider window the current usage was measured against, when known. */
  modelWindowTokens: number | null
  state: 'loading' | 'unsupported' | 'error' | 'ready'
  /** The host reports the value but won't accept a write (an older host). */
  readOnly?: boolean
  update: (tokens: number) => Promise<void>
}
