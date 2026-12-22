// Validates WeCom AI suggestion arguments before any agent is launched.
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { listCommitMessageAgentIds } from '../../shared/source-control/ai/generation/commit-message-agent-spec'
import type { WecomDraftAiSuggestArgs } from '../../shared/wecom/wecom-drafts-contract'
import {
  MAX_CURRENT_DRAFT_CHARS,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES,
  MAX_PRESET_CHARS,
  MAX_PRESET_NAME_CHARS,
  MAX_SENDER_CHARS
} from './wecom-drafts-ai-prompt'

export type ParsedSuggestArgs = WecomDraftAiSuggestArgs & { agentId: TuiAgent }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseSuggestArgs(
  args: unknown
): { ok: true; value: ParsedSuggestArgs } | { ok: false; error: string } {
  if (!isRecord(args)) {
    return { ok: false, error: '请求内容不合法' }
  }
  const stringField = (field: string): string | null => {
    const value = args[field]
    return typeof value === 'string' ? value : null
  }
  const senderName = stringField('senderName')
  const presetName = stringField('presetName')
  const presetInstruction = stringField('presetInstruction')
  const currentDraft = stringField('currentDraft')
  const agentId = stringField('agentId')
  const model = stringField('model')
  if (
    senderName === null ||
    presetName === null ||
    presetInstruction === null ||
    currentDraft === null ||
    agentId === null ||
    model === null
  ) {
    return { ok: false, error: '请求内容不合法' }
  }
  if (senderName.length > MAX_SENDER_CHARS) {
    return { ok: false, error: '联系人名称过长' }
  }
  if (presetName.length > MAX_PRESET_NAME_CHARS) {
    return { ok: false, error: '预设名称过长' }
  }
  if (!presetInstruction.trim()) {
    return { ok: false, error: '请先填写回复预设的提示词' }
  }
  if (presetInstruction.length > MAX_PRESET_CHARS) {
    return { ok: false, error: '回复预设的提示词过长' }
  }
  if (currentDraft.length > MAX_CURRENT_DRAFT_CHARS) {
    return { ok: false, error: '当前草稿内容过长' }
  }
  if (!agentId || !model || agentId.length > 60 || model.length > 200) {
    return { ok: false, error: '请选择要使用的模型' }
  }
  const rawMessages = args.messages
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, error: '没有可用于生成回复的消息' }
  }
  const messages: { receivedAt: string; text: string }[] = []
  for (const rawMessage of rawMessages.slice(-MAX_MESSAGES)) {
    if (!isRecord(rawMessage)) {
      continue
    }
    const text =
      typeof rawMessage.text === 'string' ? rawMessage.text.slice(0, MAX_MESSAGE_CHARS) : ''
    const receivedAt = typeof rawMessage.receivedAt === 'string' ? rawMessage.receivedAt : ''
    if (text.trim()) {
      messages.push({ receivedAt, text })
    }
  }
  if (messages.length === 0) {
    return { ok: false, error: '没有可用于生成回复的消息' }
  }
  const selectedAgent = listCommitMessageAgentIds().find((candidate) => candidate === agentId)
  if (!selectedAgent) {
    return { ok: false, error: '所选模型不可用，请重新选择模型' }
  }
  return {
    ok: true,
    value: {
      senderName,
      messages,
      presetName,
      presetInstruction,
      currentDraft,
      agentId: selectedAgent,
      model
    }
  }
}
