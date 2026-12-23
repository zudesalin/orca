// Grok's one-shot text task keeps the prompt on stdin and disables tools for user text.
import {
  GROK_MODEL_LIST_ARGS,
  parseGrokModelList
} from '../../../agent-session/options/model-catalog/grok-model-list-probe'
import type { CommitMessageAgentSpec } from './commit-message-agent-spec'

export const GROK_COMMIT_MESSAGE_AGENT_SPEC: CommitMessageAgentSpec = {
  id: 'grok',
  modelFlag: [{ aliases: ['--model', '-m'] }],
  effortFlag: [{ aliases: ['--reasoning-effort', '--effort'] }],
  label: 'Grok',
  binary: 'grok',
  // -p without a prompt reads stdin, keeping long replies away from Windows argv/quotes.
  promptDelivery: 'stdin',
  buildArgs: ({ model, thinkingLevel, toolFree }) => [
    '-p',
    '--output-format',
    'plain',
    ...(model && model !== 'default' ? ['--model', model] : []),
    ...(thinkingLevel ? ['--reasoning-effort', thinkingLevel] : []),
    ...(toolFree
      ? ['--no-subagents', '--disable-web-search', '--no-memory', '--permission-mode', 'dontAsk']
      : [])
  ],
  singletonOptions: [
    ['--model', '-m'],
    ['--reasoning-effort', '--effort']
  ],
  modelSource: 'dynamic',
  modelDiscovery: { binary: 'grok', args: GROK_MODEL_LIST_ARGS, parse: parseGrokModelList },
  // Seed only; the main chat catalog supplies the live discovered models.
  models: [
    { id: 'grok-4.7', label: 'Grok 4.7', isDefault: true },
    { id: 'grok-4.6', label: 'Grok 4.6' },
    { id: 'grok-4.5', label: 'Grok 4.5' }
  ],
  defaultModelId: 'grok-4.7'
}
