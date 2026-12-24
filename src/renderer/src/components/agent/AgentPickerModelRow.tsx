import { Check } from 'lucide-react'
import { CommandItem } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'

/**
 * One model row in the agent picker, for every agent: the live chat's own list and every other
 * agent's catalog list render through it, so rows, highlight and check look the same.
 */
export function AgentPickerModelRow({
  value,
  label,
  detail,
  legacy,
  unavailable,
  hint,
  current,
  disabled,
  onSelect
}: {
  value: string
  label: string
  /** Tells apart rows that share a name (one model from two providers). */
  detail?: string
  /** Marks a searched legacy model row with the shared Legacy tag. */
  legacy?: boolean
  /** A provider refusal Orca recently saw for this model. */
  unavailable?: boolean
  /** Why the model is unavailable, shown on hover and read by assistive tech. */
  hint?: string
  current: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  const t = useTranslate()
  return (
    <CommandItem
      value={value}
      keywords={detail ? [label, detail] : [label]}
      selection="palette"
      disabled={disabled}
      data-current={current}
      data-unavailable={unavailable || undefined}
      aria-current={current || undefined}
      onSelect={onSelect}
      // Keep focus in search; a pick that leaves the picker open keeps typing and Shift+Tab working.
      onMouseDown={(event) => event.preventDefault()}
    >
      <span
        className="flex min-w-0 flex-1 items-baseline gap-2"
        title={hint ?? (detail ? `${label} ${detail}` : undefined)}
      >
        <span className="min-w-0 truncate">{label}</span>
        {/* The name gives way first, so long shared names keep their providers apart. */}
        {detail ? (
          <span className="min-w-0 shrink-[0.2] truncate text-xs text-muted-foreground">
            {detail}
          </span>
        ) : null}
      </span>
      {unavailable ? (
        <span
          data-unavailable-tag=""
          className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
        >
          {t('agentPicker.unavailableTag', 'Unavailable')}
        </span>
      ) : null}
      {legacy ? (
        <span
          data-legacy-tag=""
          className="shrink-0 rounded-[4px] bg-foreground/7 px-[5px] py-px text-[10.5px] leading-[14px] text-muted-foreground"
        >
          {t('agentPicker.legacyTag', 'Legacy')}
        </span>
      ) : null}
      {/* Reserve the check slot so selecting a model cannot rewrap its label. */}
      <span className="flex size-3.5 shrink-0 items-center justify-center">
        {current ? <Check className="size-3.5 text-muted-foreground" /> : null}
      </span>
    </CommandItem>
  )
}
