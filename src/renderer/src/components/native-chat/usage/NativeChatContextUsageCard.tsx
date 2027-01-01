import type { ReactNode, RefObject } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  contextUsageRingReadout,
  contextUsageRowGroup,
  formatContextTokenCount,
  keyContextUsageRows,
  type NativeChatContextUsageSummary
} from '#shared/native-chat/native-chat-context-usage-summary'

const CATEGORY_LABELS = new Map<string, (t: Translate) => string>([
  [
    'system_prompt',
    (t) => t('components.native-chat.contextUsage.categories.systemPrompt', 'System prompt')
  ],
  [
    'system_tools',
    (t) => t('components.native-chat.contextUsage.categories.systemTools', 'System tools')
  ],
  [
    'system_tools_deferred',
    (t) => t('components.native-chat.contextUsage.categories.systemTools', 'System tools')
  ],
  ['mcp_tools', (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')],
  [
    'mcp_tools_deferred',
    (t) => t('components.native-chat.contextUsage.categories.mcpTools', 'MCP tools')
  ],
  [
    'mcp_instructions',
    (t) => t('components.native-chat.contextUsage.categories.mcpInstructions', 'MCP instructions')
  ],
  [
    'custom_agents',
    (t) => t('components.native-chat.contextUsage.categories.customAgents', 'Custom agents')
  ],
  [
    'memory_files',
    (t) => t('components.native-chat.contextUsage.categories.memoryFiles', 'Memory files')
  ],
  ['skills', (t) => t('components.native-chat.contextUsage.categories.skills', 'Skills')],
  ['messages', (t) => t('components.native-chat.contextUsage.categories.messages', 'Messages')],
  [
    'autocompact_buffer',
    (t) =>
      t('components.native-chat.contextUsage.categories.autocompactBuffer', 'Autocompact buffer')
  ],
  [
    'compact_buffer',
    (t) => t('components.native-chat.contextUsage.categories.compactBuffer', 'Compact buffer')
  ],
  ['free_space', (t) => t('components.native-chat.contextUsage.categories.freeSpace', 'Free space')]
])

const CATEGORY_COLORS = new Map<string, string>([
  ['messages', 'bg-context-usage-1'],
  ['system_tools', 'bg-context-usage-2'],
  ['skills', 'bg-context-usage-3'],
  ['memory_files', 'bg-context-usage-4'],
  ['custom_agents', 'bg-context-usage-5'],
  ['system_prompt', 'bg-context-usage-6'],
  ['mcp_tools', 'bg-context-usage-7'],
  ['mcp_instructions', 'bg-context-usage-8']
])
const RESERVED_FILL =
  'bg-[repeating-linear-gradient(135deg,color-mix(in_srgb,var(--popover-foreground)_55%,transparent)_0_2px,transparent_2px_4px)]'
/** Below this share a gap would hide the segment itself. */
const SEGMENT_GAP_MIN_PERCENTAGE = 2

type KeyedRow = ReturnType<typeof keyContextUsageRows>[number]

function rowColor(row: KeyedRow['row']): string {
  return (row.id ? CATEGORY_COLORS.get(row.id) : undefined) ?? 'bg-muted-foreground'
}

/** Deferred rows sit outside the window, so they show tokens and match no bar segment. */
export function contextUsageSource(usage: NativeChatContextUsageSummary, t: Translate): string {
  if (usage.estimated) {
    return t('components.native-chat.contextUsage.estimated', 'Estimated from the last response.')
  }
  return usage.reportedModel
    ? t('components.native-chat.contextUsage.reportedFor', 'Last reported for {{model}}', {
        model: usage.reportedModel
      })
    : t('components.native-chat.contextUsage.unknownModel', 'Last reported usage (model unknown)')
}

function ContextUsageRowList({
  rows,
  swatch,
  muted = false
}: {
  rows: readonly KeyedRow[]
  swatch?: (row: KeyedRow['row']) => string
  muted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <ul className={cn('space-y-1 text-xs', muted && 'text-muted-foreground')}>
      {rows.map(({ key, row }) => {
        const name = (row.id ? CATEGORY_LABELS.get(row.id)?.(t) : undefined) ?? row.name
        return (
          <li key={key} className="flex items-center gap-2">
            {swatch ? (
              <span aria-hidden className={cn('size-2 shrink-0 rounded-xs', swatch(row))} />
            ) : null}
            <span className="min-w-0 flex-1 truncate" title={name}>
              {name}
            </span>
            <span className="shrink-0 tabular-nums">
              {row.deferred ? formatContextTokenCount(row.tokens) : `${row.percentage}%`}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function ContextUsageCard({
  usage,
  label,
  source,
  percent,
  scrollerRef,
  headerRight,
  controls,
  footer
}: {
  usage: NativeChatContextUsageSummary
  label: string
  source: string
  percent: string
  scrollerRef: RefObject<HTMLDivElement | null>
  headerRight: ReactNode
  controls?: ReactNode
  footer: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const { filled } = contextUsageRingReadout(usage)
  const rows = keyContextUsageRows(usage.rows)
  const inGroup = (group: ReturnType<typeof contextUsageRowGroup>): KeyedRow[] =>
    rows.filter(({ row }) => contextUsageRowGroup(row) === group)
  const used = inGroup('used')
  const reserved = inGroup('reserved')
  const open = [...reserved, ...inGroup('free')]
  const deferred = inGroup('deferred')
  const { windowTokens } = usage
  const share = (row: KeyedRow['row']): string => `${(row.tokens / (windowTokens || 1)) * 100}%`
  // Categories without a color of their own share one gray, so they sit together at the end.
  const segments = [
    ...used.filter(({ row }) => row.id && CATEGORY_COLORS.has(row.id)),
    ...used.filter(({ row }) => !row.id || !CATEGORY_COLORS.has(row.id))
  ]
  return (
    <>
      <div className="shrink-0 px-4 pt-4 last:pb-4">
        <div className="flex items-baseline justify-between gap-3 text-sm">
          <span className="min-w-0 truncate font-medium">
            {t('components.native-chat.contextUsage.title', 'Context')}
          </span>
          {headerRight}
        </div>
        <div
          role="progressbar"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={filled}
          aria-valuetext={`${percent}%`}
          className="mt-2.5 flex h-2.5 overflow-hidden rounded-xs bg-popover-foreground/10"
        >
          {windowTokens && used.length > 0 ? (
            segments.map(({ key, row }) => (
              <span
                key={key}
                className={cn(
                  'shrink-0',
                  rowColor(row),
                  row.percentage > SEGMENT_GAP_MIN_PERCENTAGE &&
                    'border-r-2 border-transparent bg-clip-padding'
                )}
                style={{ width: share(row) }}
              />
            ))
          ) : (
            <span className="shrink-0 bg-primary" style={{ width: `${filled}%` }} />
          )}
          {windowTokens && reserved.length > 0 ? (
            <span
              className={cn('ml-auto shrink-0', RESERVED_FILL)}
              style={{
                width: `${(reserved.reduce((sum, { row }) => sum + row.tokens, 0) / windowTokens) * 100}%`
              }}
            />
          ) : null}
        </div>
      </div>
      <div
          ref={scrollerRef}
          className="scrollbar-sleek min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:outline-none"
        >
          {/* As wide as the card, so a scrollbar covers padding instead of shifting the values. */}
          <div className="w-[100cqi]">
            <p className="px-4 pt-3 text-2xs wrap-anywhere text-muted-foreground last:pb-4">
              {source}
            </p>
            {controls ? <div className="px-4 pt-3 last:pb-4">{controls}</div> : null}
            {used.length > 0 ? (
              <div className="px-4 pt-3 last:pb-4">
                <ContextUsageRowList rows={used} swatch={rowColor} />
              </div>
            ) : null}
            {open.length > 0 ? (
              <div className="px-4 pt-3 last:pb-4">
                <ContextUsageRowList
                  rows={open}
                  muted
                  swatch={(row) =>
                    contextUsageRowGroup(row) === 'free'
                      ? 'bg-popover-foreground/15'
                      : RESERVED_FILL
                  }
                />
              </div>
            ) : null}
            {deferred.length > 0 ? (
              <div className="mt-3 bg-popover-foreground/6 px-4 py-3 last:pb-4">
                <p className="mb-1 text-2xs text-muted-foreground">
                  {t('components.native-chat.contextUsage.onDemand', 'On demand, not counted')}
                </p>
                <ContextUsageRowList rows={deferred} />
              </div>
            ) : null}
          </div>
        </div>
      {footer}
    </>
  )
}
