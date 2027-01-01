import { useMemo, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandList
} from '@/components/ui/command'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import type { AgentModelUnavailable } from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-unavailable'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { nativeChatModelDuplicateNameDetails } from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-duplicate-names'
import {
  nativeChatModelSearchIndex,
  nativeChatModelSearchMatcher,
  nativeChatModelSearchText
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-model-search'
import { sayNativeChatSessionOptionTranslated as say } from './native-chat-session-option-labels-text'
import { NativeChatSessionOptionWriteGroup } from './NativeChatSessionOptionWriteGroup'
import { modelPickerSections } from '../../../../../../../shared/agent-session/options/model-catalog/legacy-agent-models'
import { AgentPickerModelRow } from '../../../../agent/AgentPickerModelRow'
import { AgentPickerLegacyModelsToggle } from '../../../../agent/AgentPickerLegacyModelsToggle'
import { useLegacyModelsExpanded } from '../../../../agent/use-legacy-models-expanded'
import { useSetupModelHighlight } from '../../../../agent/use-setup-model-highlight'
import { NativeChatModelCliUpdatePrompt } from './NativeChatModelCliUpdatePrompt'
import { resolveModelCliUpdatePrompt } from '#shared/native-chat/input/session-options/native-chat-model-cli-update'

type NativeChatModelComboboxProps = {
  choices: readonly SessionOptionSelectChoice[]
  currentValue: string | undefined
  /** Choices stay listed and searchable, but cannot be picked. */
  readOnly: boolean
  readOnlyReason: string | null
  /** A write is in flight; the rows take no pick until it settles, and the search stays usable. */
  busy: boolean
  /** Called for every pick, the current model too; the caller decides whether it writes. The list stays as it is. */
  onSelect: (value: string) => void
  /** The chat host's own CLI, too old for models on Orca's list. */
  cliUpdate?: SessionOptionsCliUpdate
  /** Re-list the host's models now; absent when the host cannot relist. */
  onRefresh?: () => void
  refreshing?: boolean
  /** Override search placeholder, e.g. "Search Claude models…" inside the many-harness switcher. */
  placeholder?: string
}

export function NativeChatModelCombobox({
  choices,
  currentValue,
  readOnly,
  readOnlyReason,
  busy,
  onSelect,
  cliUpdate,
  onRefresh,
  refreshing = false,
  placeholder
}: NativeChatModelComboboxProps): React.JSX.Element {
  const t = useTranslate()
  const searchLabel =
    placeholder ?? t('components.native-chat.composer.searchModels', 'Search models…')
  const refreshLabel = t('agentPicker.refreshModels', 'Refresh models')
  const unavailableHint = (unavailable: AgentModelUnavailable): string =>
    unavailable.cause === 'providerOff'
      ? t(
          'components.native-chat.composer.providerOffHint',
          "The provider is switched off. Turn it back on in the provider's app (Magpie: Providers), then refresh models."
        )
      : t(
          'components.native-chat.composer.modelNotFoundHint',
          'The provider no longer serves this model. Pick another model, or refresh models.'
        )
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  const [legacyExpanded, toggleLegacy] = useLegacyModelsExpanded(
    choices.some((choice) => choice.value === currentValue && choice.legacy)
  )
  const currentChoice = choices.find((choice) => choice.value === currentValue)
  const currentUnavailable = currentChoice?.unavailable
  const unavailableList = choices.flatMap((choice) =>
    choice.unavailable ? [choice.unavailable] : []
  )
  const allUnavailable = choices.length > 0 && unavailableList.length === choices.length
  const unavailableHints = [...new Set(unavailableList.map(unavailableHint))]
  const bannerHints = currentUnavailable ? [unavailableHint(currentUnavailable)] : unavailableHints
  const showUnavailableFootnote =
    !currentUnavailable && !allUnavailable && unavailableHints.length > 0
  const matcher = useMemo(() => nativeChatModelSearchMatcher(query), [query])
  // A query of only "/" or "-" filters nothing, so it browses rather than revealing search-only rows.
  const searching = matcher !== null
  // Built on a list's first search and reused after; cmdk asks for every row on every keystroke.
  const searchTexts = searching
    ? nativeChatModelSearchIndex(choices, (choice) => nativeChatSessionChoiceLabel(choice, say))
    : null
  // Why not cmdk's scorer: it matches scattered letters and reorders the host's list.
  const modelChoiceFilter = (value: string, search: string, keywords?: string[]): number => {
    const matches = search === query ? matcher : nativeChatModelSearchMatcher(search)
    if (!matches) {
      return 1
    }
    const text = searchTexts?.get(value) ?? nativeChatModelSearchText([value, ...(keywords ?? [])])
    return matches(text) ? 1 : 0
  }
  const sections = modelPickerSections({
    models: choices,
    current: currentValue,
    query: searching ? query : '',
    expanded: legacyExpanded
  })
  const listedModelIds = useMemo(() => new Set(choices.map((choice) => choice.value)), [choices])
  // A model the CLI already lists is pickable, whatever the list says it needs.
  const promptMatch = useMemo(
    () => resolveModelCliUpdatePrompt(cliUpdate, listedModelIds, query),
    [cliUpdate, listedModelIds, query]
  )
  const duplicateDetails = nativeChatModelDuplicateNameDetails(
    [...sections.rows, ...(sections.legacy?.rows ?? [])],
    (choice) => nativeChatSessionChoiceLabel(choice, say)
  )
  const renderChoice = (choice: SessionOptionSelectChoice) => {
    const label = nativeChatSessionChoiceLabel(choice, say)
    const current = choice.value === currentValue
    const unavailable = Boolean(choice.unavailable)
    return (
      <AgentPickerModelRow
        key={choice.value}
        value={choice.value}
        label={label}
        detail={duplicateDetails.get(choice.value)}
        legacy={Boolean(searching && choice.legacy)}
        unavailable={unavailable}
        {...(choice.unavailable ? { hint: unavailableHint(choice.unavailable) } : {})}
        current={current}
        disabled={readOnly || unavailable}
        onSelect={() => {
          if (!unavailable) {
            onSelect(choice.value)
          }
        }}
      />
    )
  }
  const start =
    currentValue !== undefined &&
    (sections.rows.some((choice) => choice.value === currentValue) ||
      sections.legacy?.rows.some((choice) => choice.value === currentValue))
      ? currentValue
      : undefined
  const highlight = useSetupModelHighlight(list, start, searching ? query : '', choices.length)
  return (
    <div className="contents" onKeyDown={highlight.endKey}>
      <Command
        ref={list}
        surface="inline"
        density="model"
        // The agent picker's flat surface, so this list matches every other agent's.
        data-agent-launch-setup=""
        label={searchLabel}
        filter={modelChoiceFilter}
        {...highlight.command}
        onKeyDown={highlight.onKeyDown}
      >
        <CommandInput
          ref={search}
          placeholder={searchLabel}
          value={query}
          onValueChange={setQuery}
          trailing={
            onRefresh ? (
              <span className="ml-1 flex shrink-0 items-center">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={refreshLabel}
                      disabled={refreshing}
                      onClick={onRefresh}
                      // Why: a click keeps focus, and typing, in the search field.
                      onMouseDown={(event) => event.preventDefault()}
                      // The model list picks its highlighted row on Enter; this button's keys are its own.
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          event.stopPropagation()
                          onRefresh()
                        }
                      }}
                    >
                      <RefreshCw
                        className={cn(refreshing && 'animate-spin motion-reduce:animate-none')}
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {refreshLabel}
                  </TooltipContent>
                </Tooltip>
              </span>
            ) : undefined
          }
        />
        {readOnly && readOnlyReason ? (
          <div className="px-3 py-1.5 text-xs text-muted-foreground">{readOnlyReason}</div>
        ) : null}
        {currentUnavailable || allUnavailable ? (
          <div
            role="status"
            data-model-unavailable-notice={currentUnavailable ? 'current' : 'all'}
            className="flex flex-col gap-0.5 border-b border-border px-3 py-2 text-xs text-muted-foreground"
          >
            <div className="font-medium text-foreground">
              {currentUnavailable
                ? t(
                    'components.native-chat.composer.modelUnavailable',
                    '{{model}} is unavailable right now.',
                    {
                      model: currentChoice
                        ? nativeChatSessionChoiceLabel(currentChoice, say)
                        : (currentValue ?? '')
                    }
                  )
                : t(
                    'components.native-chat.composer.allModelsUnavailable',
                    'None of the listed models can be used right now.'
                  )}
            </div>
            {bannerHints.map((hint) => (
              <p key={hint}>{hint}</p>
            ))}
          </div>
        ) : null}
        <CommandList
          animateHeight
          className="max-h-[min(233px,60vh)] h-[min(var(--cmdk-list-height),233px,60vh)]"
          // cmdk rows override inherited aria-disabled, so announce pending writes on the list too.
          aria-busy={busy}
          // Keep focus in search; model changes can remove or disable the clicked option.
          onMouseDown={(event) => {
            event.preventDefault()
            search.current?.focus()
          }}
        >
          {!promptMatch ? (
            <CommandEmpty>
              {choices.length === 0
                ? t(
                    'components.native-chat.composer.noModelsAvailable',
                    'No models are available right now. Refresh models, or check the provider settings.'
                  )
                : t(
                    'components.native-chat.composer.noModelsMatch',
                    'No models match your search.'
                  )}
            </CommandEmpty>
          ) : null}
          {cliUpdate && promptMatch ? (
            <NativeChatModelCliUpdatePrompt match={promptMatch} cliUpdate={cliUpdate} />
          ) : null}
          <NativeChatSessionOptionWriteGroup busy={busy}>
            <CommandGroup>
              {/* One keyed array, so a row moving between sections keeps its highlight. */}
              {[
                ...sections.rows.map(renderChoice),
                <AgentPickerLegacyModelsToggle
                  key="legacy-toggle"
                  total={sections.legacy?.count ?? 0}
                  expanded={legacyExpanded}
                  selection="palette"
                  onToggle={toggleLegacy}
                />,
                ...(sections.legacy?.rows ?? []).map(renderChoice)
              ]}
            </CommandGroup>
          </NativeChatSessionOptionWriteGroup>
        </CommandList>
        {showUnavailableFootnote ? (
          <div
            data-model-unavailable-hint=""
            className="flex flex-col gap-0.5 border-t border-border px-3 py-1.5 text-2xs text-muted-foreground"
          >
            {unavailableHints.map((hint) => (
              <p key={hint}>{hint}</p>
            ))}
          </div>
        ) : null}
      </Command>
    </div>
  )
}
