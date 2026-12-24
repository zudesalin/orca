import { TooltipProvider } from '@/components/ui/tooltip'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'

const claudeChoices: SessionOptionSelectChoice[] = [
  { value: 'claude-opus-5', label: 'Opus 5' },
  { value: 'claude-sonnet-5', label: 'Sonnet 5' },
  { value: 'claude-opus-4-8', label: 'Opus 4.8', legacy: true }
]
const codexChoices: SessionOptionSelectChoice[] = [
  { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { value: 'gpt-6-sol', label: 'GPT-6-Sol', legacy: true }
]
const unavailableChoices: SessionOptionSelectChoice[] = [
  {
    value: 'qwen4-local/qwen4-uncensored',
    label: 'Qwen4 Uncensored',
    unavailable: {
      cause: 'providerOff',
      detail:
        "qwen4-local is switched off in Magpie, so 'qwen4-local/qwen4-uncensored' is not served"
    }
  },
  { value: 'grok-5', label: 'Grok 5' },
  {
    value: 'glm-5',
    label: 'GLM 5',
    unavailable: {
      cause: 'modelNotFound',
      detail: 'The model glm-5 does not exist for this account.'
    }
  }
]
const allUnavailableChoices: SessionOptionSelectChoice[] = [
  unavailableChoices[0],
  {
    value: 'glm-5',
    label: 'GLM 5',
    unavailable: { cause: 'modelNotFound' }
  }
]

const noop = () => {}
const claudeUpdate = (
  phase: SessionOptionsCliUpdate['phase'],
  runnable = true
): SessionOptionsCliUpdate => ({
  agent: 'claude',
  models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }],
  runnable,
  manual: runnable ? null : { command: 'brew upgrade --cask claude-code' },
  phase,
  start: noop,
  openFailure: noop
})
const codexUpdate = (
  phase: SessionOptionsCliUpdate['phase'],
  runnable = true
): SessionOptionsCliUpdate => ({
  agent: 'codex',
  models: [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', minVersion: '0.169.1' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', minVersion: '0.169.1' }
  ],
  runnable,
  manual: runnable ? null : { command: 'npm install -g @openai/codex@latest' },
  phase,
  start: noop,
  openFailure: noop
})
const claudeHomebrewLag: SessionOptionsCliUpdate = {
  ...claudeUpdate('idle', false),
  models: [],
  manual: null,
  channelLag: {
    agent: 'claude',
    installedVersion: '2.1.275',
    channelLatestVersion: '2.1.275',
    models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }],
    switchCommand: 'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
  }
}

function picker(
  choices: SessionOptionSelectChoice[],
  cliUpdate: SessionOptionsCliUpdate | undefined,
  interact?: (frame: HTMLElement) => Promise<void>,
  options: { currentValue?: string; refresh?: boolean; refreshing?: boolean } = {}
) {
  return defineFixture({
    width: 340,
    render: () => (
      <TooltipProvider>
        <div className="native-chat-appearance rounded-md border bg-popover p-1 text-popover-foreground">
          <NativeChatModelCombobox
            choices={choices}
            currentValue={options.currentValue ?? choices[0]?.value}
            readOnly={false}
            readOnlyReason={null}
            busy={false}
            onSelect={noop}
            cliUpdate={cliUpdate}
            {...(options.refresh !== undefined
              ? { onRefresh: noop, refreshing: options.refreshing === true }
              : {})}
          />
        </div>
      </TooltipProvider>
    ),
    ...(interact ? { interact } : {})
  })
}

async function typeSearch(frame: HTMLElement, query: string): Promise<void> {
  const input = frame.querySelector<HTMLInputElement>('[cmdk-input]')
  if (!input) {
    return
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, query)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 50))
}

export const claudeTooOld = picker(claudeChoices, claudeUpdate('idle'))
export const claudeUpdating = picker(claudeChoices, claudeUpdate('running'))
export const claudeUpdateFailed = picker(claudeChoices, claudeUpdate('failed'))
export const claudeHomebrewCaskLag = picker(claudeChoices, claudeHomebrewLag)
export const codexTooOld = picker(codexChoices, codexUpdate('idle'))
export const codexUpdating = picker(codexChoices, codexUpdate('running'))
export const codexUpdateFailed = picker(codexChoices, codexUpdate('failed'))
export const codexManualUpdate = picker(codexChoices, codexUpdate('idle', false))
export const codexSearchMatchesUnavailable = picker(codexChoices, codexUpdate('idle'), (frame) =>
  typeSearch(frame, 'gpt-6.2-astra')
)
export const modelUnavailableCurrent = picker(unavailableChoices, undefined, undefined, {
  currentValue: 'qwen4-local/qwen4-uncensored',
  refresh: true
})
export const modelUnavailableOtherRow = picker(unavailableChoices, undefined, undefined, {
  currentValue: 'grok-5',
  refresh: true
})
export const modelUnavailableAll = picker(allUnavailableChoices, undefined, undefined, {
  currentValue: 'qwen4-local/qwen4-uncensored',
  refresh: true
})
export const modelUnavailableRefreshing = picker(unavailableChoices, undefined, undefined, {
  currentValue: 'grok-5',
  refresh: true,
  refreshing: true
})
export const noModelsAvailable = picker([], undefined, undefined, {
  currentValue: undefined,
  refresh: true
})
