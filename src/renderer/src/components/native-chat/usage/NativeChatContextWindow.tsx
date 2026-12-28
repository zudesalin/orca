import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatContextTokenCount } from '#shared/native-chat/native-chat-context-usage-summary'
import {
  NATIVE_CHAT_CONTEXT_WINDOW_MAX_TOKENS,
  NATIVE_CHAT_CONTEXT_WINDOW_MIN_TOKENS
} from '#shared/native-chat/native-chat-context-window'
import type { NativeChatContextWindowControl } from './native-chat-context-window-control'

function contextWindowSummaryText(control: NativeChatContextWindowControl, t: Translate): string {
  if (control.state === 'loading') {
    return t('components.native-chat.contextUsage.contextWindowLoading', 'Loading…')
  }
  if (control.state !== 'ready') {
    return t(
      'components.native-chat.contextUsage.contextWindowUnavailable',
      'Update Orca on this host to change context size.'
    )
  }
  if (control.overrideTokens > 0) {
    return formatContextTokenCount(control.overrideTokens)
  }
  return control.modelWindowTokens !== null && control.modelWindowTokens > 0
    ? t('components.native-chat.contextUsage.contextWindowAuto', 'Auto ({{window}})', {
        window: formatContextTokenCount(control.modelWindowTokens)
      })
    : t('components.native-chat.contextUsage.contextWindowAutoUnknown', 'Auto')
}

async function saveContextWindowTokens(
  control: NativeChatContextWindowControl,
  tokens: number,
  onDone: () => void,
  setSaving: (saving: boolean) => void
): Promise<void> {
  setSaving(true)
  try {
    await control.update(tokens)
    onDone()
  } finally {
    setSaving(false)
  }
}

function ContextWindowEditor({
  control,
  onDone
}: {
  control: NativeChatContextWindowControl
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const modelWindow = control.modelWindowTokens
  const [draft, setDraft] = useState(() =>
    control.overrideTokens > 0
      ? String(control.overrideTokens)
      : modelWindow !== null && modelWindow > 0
        ? String(modelWindow)
        : ''
  )
  const [saving, setSaving] = useState(false)
  const parsed = Number(draft)
  const valid =
    draft.trim() !== '' &&
    Number.isInteger(parsed) &&
    parsed >= NATIVE_CHAT_CONTEXT_WINDOW_MIN_TOKENS &&
    parsed <= NATIVE_CHAT_CONTEXT_WINDOW_MAX_TOKENS
  const aboveModelWindow =
    control.overrideTokens > 0 &&
    modelWindow !== null &&
    modelWindow > 0 &&
    control.overrideTokens > modelWindow
  const apply = (tokens: number): void => {
    if (saving) {
      return
    }
    void saveContextWindowTokens(control, tokens, onDone, setSaving)
  }
  return (
    <form
      data-native-chat-context-window-editor=""
      className="mt-2 rounded-md border border-border p-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) {
          apply(parsed)
        }
      }}
    >
      <label htmlFor={inputId} className="block text-xs text-muted-foreground">
        {t('components.native-chat.contextUsage.contextWindow', 'Context size')} (
        {t('components.native-chat.contextUsage.contextWindowTokens', 'tokens')})
      </label>
      <div className="mt-1 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={NATIVE_CHAT_CONTEXT_WINDOW_MIN_TOKENS}
            max={NATIVE_CHAT_CONTEXT_WINDOW_MAX_TOKENS}
            step={1}
            value={draft}
            disabled={saving}
            placeholder="200000"
            aria-invalid={draft.trim() !== '' && !valid}
            aria-label={t(
              'components.native-chat.contextUsage.contextWindowInputLabel',
              'Context window size in tokens'
            )}
            density="compact"
            onMouseDown={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={!valid || saving}
          data-native-chat-context-window-save=""
        >
          {t('common.save', 'Save')}
        </Button>
      </div>
      <p className="mt-2 text-2xs text-muted-foreground">
        {t(
          'components.native-chat.contextUsage.contextWindowDescription',
          'Context window size used for usage and auto-compact in main and work chats on this host. The model still enforces its own limit.'
        )}
      </p>
      {aboveModelWindow ? (
        <p className="mt-2 text-2xs text-destructive" data-native-chat-context-window-warning="">
          {t(
            'components.native-chat.contextUsage.contextWindowAboveModel',
            "Larger than this model's {{window}} window. The model may reject requests before auto-compact runs.",
            { window: formatContextTokenCount(modelWindow) }
          )}
        </p>
      ) : null}
      {control.overrideTokens > 0 ? (
        <div className="mt-2 flex justify-end">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            data-native-chat-context-window-reset=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => apply(0)}
          >
            {t('components.native-chat.contextUsage.contextWindowReset', 'Use model default')}
          </Button>
        </div>
      ) : null}
    </form>
  )
}

/** Context-window size row and its inline editor inside the context popover. */
export function ContextWindowSection({
  control,
  open,
  editable,
  onToggle
}: {
  control: NativeChatContextWindowControl
  open: boolean
  editable: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="mt-2 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.contextWindow', 'Context size')}
        </span>
        <button
          type="button"
          data-native-chat-context-window-trigger=""
          data-native-chat-context-window-state={control.state}
          aria-expanded={open}
          disabled={!editable}
          className="rounded-sm tabular-nums text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:text-muted-foreground disabled:hover:no-underline"
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            event.preventDefault()
            if (editable) {
              onToggle()
            }
          }}
        >
          {contextWindowSummaryText(control, t)}
        </button>
      </div>
      {open && editable ? (
        <ContextWindowEditor
          key={`${control.overrideTokens}:${control.modelWindowTokens ?? 0}`}
          control={control}
          onDone={onToggle}
        />
      ) : null}
    </>
  )
}
