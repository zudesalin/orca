/** How the context-usage card drives manual compaction for its session. */
export type NativeChatContextCompactionControl = {
  /** Compacts through the session's existing `/compact` command. */
  onCompact: () => void
  /** Why compaction is unavailable now; the button is disabled and shows this hint. */
  unavailableReason?: string | null
  /** A compaction is already running for this session. */
  compacting?: boolean
  /** A compact request from this control is still on its way to the host. */
  pending?: boolean
}
