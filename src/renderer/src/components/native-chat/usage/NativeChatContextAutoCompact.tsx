import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import {
  NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MAX_PERCENT,
  NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MIN_PERCENT,
  SUGGESTED_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT
} from '#shared/native-chat/native-chat-auto-compact'
import type { NativeChatAutoCompactControl } from './native-chat-auto-compact-control'

export function autoCompactSummaryText(
  control: NativeChatAutoCompactControl,
  t: Translate
): string {
  if (control.state === 'loading') {
    return t('components.native-chat.contextUsage.autoCompactLoading', 'Loading…')
  }
  if (control.state !== 'ready') {
    return t(
      'components.native-chat.contextUsage.autoCompactUnavailable',
      'Update Orca on this host to change auto-compact.'
    )
  }
  return control.thresholdPercent > 0
    ? t('components.native-chat.contextUsage.autoCompactAt', 'At {{percent}}%', {
        percent: control.thresholdPercent
      })
    : t('components.native-chat.contextUsage.autoCompactOff', 'Off')
}

async function saveAutoCompactThreshold(
  control: NativeChatAutoCompactControl,
  percent: number,
  onDone: () => void,
  setSaving: (saving: boolean) => void
): Promise<void> {
  setSaving(true)
  try {
    await control.update(percent)
    onDone()
  } finally {
    setSaving(false)
  }
}

function ContextAutoCompactUnsupportedNote(): React.JSX.Element {
  const t = useTranslate()
  return (
    <p
      className="mt-1.5 text-2xs text-muted-foreground"
      data-native-chat-auto-compact-unsupported=""
    >
      {t(
        'components.native-chat.contextUsage.autoCompactAgentUnsupported',
        "This agent can't compact the conversation, so the threshold won't run here."
      )}
    </p>
  )
}

function ContextAutoCompactEditor({
  control,
  onDone
}: {
  control: NativeChatAutoCompactControl
  onDone: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const inputId = useId()
  const [draft, setDraft] = useState(() =>
    String(
      control.thresholdPercent > 0
        ? control.thresholdPercent
        : SUGGESTED_NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_PERCENT
    )
  )
  const [saving, setSaving] = useState(false)
  const parsed = Number(draft)
  const valid =
    draft.trim() !== '' &&
    Number.isInteger(parsed) &&
    parsed >= NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MIN_PERCENT &&
    parsed <= NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MAX_PERCENT
  const apply = (percent: number): void => {
    if (saving) {
      return
    }
    void saveAutoCompactThreshold(control, percent, onDone, setSaving)
  }
  return (
    <form
      data-native-chat-auto-compact-editor=""
      className="mt-2 rounded-md border border-border p-2"
      onSubmit={(event) => {
        event.preventDefault()
        if (valid) {
          apply(parsed)
        }
      }}
    >
      <div className="flex items-center gap-2">
        <label htmlFor={inputId} className="shrink-0 text-xs text-muted-foreground">
          {t('components.native-chat.contextUsage.autoCompactThreshold', 'Threshold')}
        </label>
        <div className="relative min-w-0 flex-1">
          <Input
            id={inputId}
            type="number"
            inputMode="numeric"
            min={NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MIN_PERCENT}
            max={NATIVE_CHAT_AUTO_COMPACT_THRESHOLD_MAX_PERCENT}
            step={1}
            value={draft}
            disabled={saving}
            aria-label={t(
              'components.native-chat.contextUsage.autoCompactInputLabel',
              'Auto-compact threshold percentage'
            )}
            density="compact"
            adornment="trailing"
            onMouseDown={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)}
          />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-2xs text-muted-foreground">
            %
          </span>
        </div>
        <Button
          type="submit"
          variant="outline"
          size="sm"
          disabled={!valid || saving}
          data-native-chat-auto-compact-save=""
        >
          {t('common.save', 'Save')}
        </Button>
      </div>
      <p className="mt-2 text-2xs text-muted-foreground">
        {t(
          'components.native-chat.contextUsage.autoCompactDescription',
          'Compact this chat automatically when context usage reaches this percentage. Applies to main and work chats on this host.'
        )}
      </p>
      <div className="mt-2 flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          {control.supported === false ? <ContextAutoCompactUnsupportedNote /> : null}
        </div>
        {control.thresholdPercent > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            data-native-chat-auto-compact-off=""
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => apply(0)}
          >
            {t('components.native-chat.contextUsage.autoCompactTurnOff', 'Turn off')}
          </Button>
        ) : null}
      </div>
    </form>
  )
}

/** Auto-compact threshold row and its inline editor inside the context popover. */
export function ContextAutoCompactSection({
  control,
  open,
  editable,
  onToggle
}: {
  control: NativeChatAutoCompactControl
  open: boolean
  editable: boolean
  onToggle: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div className="mt-3 flex items-center justify-between gap-3 text-xs">
        <span className="text-muted-foreground">
          {t('components.native-chat.contextUsage.autoCompact', 'Auto-compact')}
        </span>
        <button
          type="button"
          data-native-chat-auto-compact-trigger=""
          data-native-chat-auto-compact-state={control.state}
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
          {autoCompactSummaryText(control, t)}
        </button>
      </div>
      {open && editable ? (
        <ContextAutoCompactEditor
          key={control.thresholdPercent}
          control={control}
          onDone={onToggle}
        />
      ) : null}
      {control.supported === false && !open ? <ContextAutoCompactUnsupportedNote /> : null}
    </>
  )
}
