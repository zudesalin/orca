import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { summarizeContextUsage } from '#shared/native-chat/native-chat-context-usage-summary'
import { applyNativeChatContextWindowOverride } from '#shared/native-chat/native-chat-context-window'
import { NativeChatContextUsageRing } from './NativeChatContextUsageRing'

const usage = summarizeContextUsage({
  usedTokens: 607_700,
  windowTokens: 1_000_000,
  percentage: 61,
  estimated: false,
  categories: [
    { name: 'System prompt', tokens: 4_100 },
    { name: 'System tools', tokens: 8_900 },
    { name: 'MCP tools (deferred)', tokens: 542_000, deferred: true },
    { name: 'System tools (deferred)', tokens: 17_000, deferred: true },
    { name: 'Memory files', tokens: 5_700 },
    { name: 'Messages', tokens: 589_000 },
    { name: 'Free space', tokens: 359_300 },
    { name: 'Autocompact buffer', tokens: 33_000 }
  ]
})

const percentOnlyUsage = summarizeContextUsage({
  usedTokens: null,
  windowTokens: null,
  percentage: 37,
  estimated: false,
  categories: []
})

const compactedUsage = summarizeContextUsage({
  usedTokens: 159_600,
  windowTokens: 1_000_000,
  percentage: 15,
  estimated: true,
  categories: [{ name: 'Messages', tokens: 150_000 }]
})

const noop = (): void => {}
const readyCompaction = { onCompact: noop }
const readyAutoCompact = {
  thresholdPercent: 80,
  state: 'ready' as const,
  supported: true,
  update: async (): Promise<void> => {}
}

const readyContextWindow = {
  overrideTokens: 0,
  modelWindowTokens: 1_000_000,
  state: 'ready' as const,
  update: async (): Promise<void> => {}
}

const overriddenUsage = summarizeContextUsage(
  applyNativeChatContextWindowOverride(
    {
      usedTokens: 159_600,
      windowTokens: 1_000_000,
      percentage: 16,
      estimated: true,
      categories: [{ name: 'Messages', tokens: 150_000 }]
    },
    200_000
  )
)

const largerThanModelWindow = {
  ...readyContextWindow,
  overrideTokens: 2_000_000
}

const aboveModelUsage = summarizeContextUsage(
  applyNativeChatContextWindowOverride(
    {
      usedTokens: 159_600,
      windowTokens: 1_000_000,
      percentage: 16,
      estimated: true,
      categories: [{ name: 'Messages', tokens: 150_000 }]
    },
    2_000_000
  )
)

const settle = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))

function ringIn(frame: HTMLElement): HTMLButtonElement {
  const ring = frame.querySelector<HTMLButtonElement>('button[data-native-chat-context-usage]')
  if (!ring) {
    throw new Error('Context usage ring is missing.')
  }
  return ring
}

function popoverContent(): HTMLElement {
  const content = document.querySelector<HTMLElement>('[data-slot="popover-content"]')
  if (!content) {
    throw new Error('Context usage popover did not open.')
  }
  return content
}

function compactProbeWith(
  compaction: {
    compacting?: boolean
    unavailableReason?: string
  },
  onCompact?: () => void
): React.JSX.Element {
  function Probe(): React.JSX.Element {
    const count = useRef(0)
    const probe = useRef<HTMLOutputElement>(null)
    return (
      <>
        <NativeChatContextUsageRing
          usage={compactedUsage}
          compaction={{
            ...compaction,
            onCompact: () => {
              count.current += 1
              probe.current?.setAttribute('data-compact-count', String(count.current))
              onCompact?.()
            }
          }}
          autoCompact={readyAutoCompact}
          contextWindow={readyContextWindow}
        />
        <output ref={probe} data-compact-count="0" hidden />
      </>
    )
  }
  return <Probe />
}

export const deferredTools = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={usage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={readyContextWindow}
      />
    </div>
  ),
  interact: (frame) => {
    ringIn(frame).click()
  }
})

const localizedBreakdown = summarizeContextUsage({
  usedTokens: 400,
  windowTokens: 1_000,
  percentage: 40,
  estimated: false,
  categories: [
    { id: 'free_space', name: 'Free space', tokens: 600 },
    { id: 'messages', name: 'Messages', tokens: 300 },
    { name: 'Provider detail', tokens: 100 },
    { id: 'mcp_tools_deferred', name: 'MCP tools (deferred)', tokens: 75, deferred: true }
  ]
})

export const localizedZh = defineFixture({
  ...deferredTools,
  render: () => (
    <div className="flex h-96 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={localizedBreakdown}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={readyContextWindow}
      />
    </div>
  ),
  interact: async (frame) => {
    await setRendererUiLanguage('zh')
    await deferredTools.interact?.(frame)
  }
})

export const percentOnly = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-40 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={percentOnlyUsage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={{ ...readyContextWindow, modelWindowTokens: null }}
      />
    </div>
  ),
  interact: (frame) => {
    ringIn(frame).click()
  }
})

export const compacting = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-72 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={compactedUsage}
        compaction={{ compacting: true, onCompact: noop }}
        autoCompact={readyAutoCompact}
        contextWindow={readyContextWindow}
      />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const button = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-compact]'
    )
    if (!button?.disabled || button.dataset.nativeChatContextCompact !== 'busy') {
      throw new Error('Compacting state did not disable the compact button.')
    }
  }
})

function UnavailableRing(): React.JSX.Element {
  const t = useTranslate()
  return (
    <NativeChatContextUsageRing
      usage={compactedUsage}
      compaction={{
        unavailableReason: t(
          'components.native-chat.contextUsage.compactUnsupported',
          "This agent can't compact the conversation."
        ),
        onCompact: noop
      }}
      autoCompact={{ ...readyAutoCompact, supported: false }}
      contextWindow={readyContextWindow}
    />
  )
}

export const unavailable = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-72 items-end justify-end bg-background p-4">
      <UnavailableRing />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const button = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-compact]'
    )
    if (!button?.disabled || button.dataset.nativeChatContextCompact !== 'unavailable') {
      throw new Error('Unavailable state did not disable the compact button.')
    }
  }
})

export const singleClickOpensOnly = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-72 items-end justify-end bg-background p-4">{compactProbeWith({})}</div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const count = frame.querySelector('[data-compact-count]')?.getAttribute('data-compact-count')
    if (count !== '0') {
      throw new Error(`A single click compacted ${count} times.`)
    }
    const button = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-compact]'
    )
    if (!button || button.disabled || button.dataset.nativeChatContextCompact !== 'ready') {
      throw new Error('The ready compact button is missing or disabled.')
    }
  }
})

export const doubleClickCompacts = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-72 items-end justify-end bg-background p-4">{compactProbeWith({})}</div>
  ),
  interact: async (frame) => {
    const ring = ringIn(frame)
    ring.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
    ring.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 }))
    ring.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 }))
    await settle()
    const count = frame.querySelector('[data-compact-count]')?.getAttribute('data-compact-count')
    if (count !== '1') {
      throw new Error(`A double-click compacted ${count} times.`)
    }
    popoverContent()
  }
})

export const autoCompactEditing = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-80 items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={usage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={readyContextWindow}
      />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const line = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-usage-line]'
    )
    if (!line) {
      throw new Error('The context usage line is missing.')
    }
    line.click()
    await settle()
    if (!popoverContent().querySelector('[data-native-chat-auto-compact-editor]')) {
      throw new Error('The auto-compact threshold editor did not open.')
    }
  }
})

export const contextWindowEditing = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[40rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={compactedUsage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={readyContextWindow}
      />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const trigger = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-window-trigger]'
    )
    if (!trigger) {
      throw new Error('The context size trigger is missing.')
    }
    trigger.click()
    await settle()
    if (!popoverContent().querySelector('[data-native-chat-context-window-editor]')) {
      throw new Error('The context size editor did not open.')
    }
  }
})

export const contextWindowOverride = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[40rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={overriddenUsage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={{ ...readyContextWindow, overrideTokens: 200_000 }}
      />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const trigger = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-window-trigger]'
    )
    trigger?.click()
    await settle()
  }
})

export const contextWindowAboveModel = defineFixture({
  width: 360,
  render: () => (
    <div className="flex h-[40rem] items-end justify-end bg-background p-4">
      <NativeChatContextUsageRing
        usage={aboveModelUsage}
        compaction={readyCompaction}
        autoCompact={readyAutoCompact}
        contextWindow={largerThanModelWindow}
      />
    </div>
  ),
  interact: async (frame) => {
    ringIn(frame).click()
    await settle()
    const trigger = popoverContent().querySelector<HTMLButtonElement>(
      'button[data-native-chat-context-window-trigger]'
    )
    trigger?.click()
    await settle()
    if (!popoverContent().querySelector('[data-native-chat-context-window-warning]')) {
      throw new Error('The above-model warning is missing.')
    }
  }
})
