/** Host-wide auto-compaction threshold as the context-usage card reads and writes it. */
export type NativeChatAutoCompactControl = {
  thresholdPercent: number
  state: 'loading' | 'unsupported' | 'error' | 'ready'
  /** The host reports the value but won't accept a write (an older host). */
  readOnly?: boolean
  /** False when this chat's agent cannot run `/compact`. */
  supported?: boolean
  update: (thresholdPercent: number) => Promise<void>
}
