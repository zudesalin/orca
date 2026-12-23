import { firstMarkdownPlainLine } from '../markdown/markdown-plain-line'

export const ORCHESTRATION_TASK_TITLE_MAX_LENGTH = 80
export const ORCHESTRATION_DISPLAY_NAME_MAX_LENGTH = 160
// Bounds the Markdown pass on one huge spec line; a heading's link fits well within it.
const SPEC_LINE_SCAN_LIMIT = 4_000
const WORKER_FALLBACK_TITLE_PREFIX = 'Worker'

export type OrchestrationTaskDisplayMetadata = {
  taskTitle: string
  displayName: string
}

/** A stable, distinguishable title for a task whose spec carried no readable words. */
export function orchestrationWorkerFallbackTitle(taskId: string): string {
  const id = taskId.trim()
  return id ? `${WORKER_FALLBACK_TITLE_PREFIX} ${id}` : WORKER_FALLBACK_TITLE_PREFIX
}

export function buildOrchestrationTaskDisplayMetadata(input: {
  spec: string
  taskTitle?: string | null
  displayName?: string | null
  fallbackTitle?: string | null
}): OrchestrationTaskDisplayMetadata {
  const explicitTitle = normalizeSingleLine(input.taskTitle, ORCHESTRATION_TASK_TITLE_MAX_LENGTH)
  const explicitDisplay = normalizeSingleLine(
    input.displayName,
    ORCHESTRATION_DISPLAY_NAME_MAX_LENGTH
  )
  const taskTitle =
    explicitTitle ||
    deriveTaskTitleFromSpec(input.spec) ||
    explicitDisplay ||
    normalizeSingleLine(input.fallbackTitle, ORCHESTRATION_TASK_TITLE_MAX_LENGTH)
  const displayName = explicitDisplay || taskTitle
  return { taskTitle, displayName }
}

function deriveTaskTitleFromSpec(spec: string): string {
  return normalizeSingleLine(
    firstMarkdownPlainLine(spec, { lineLimit: SPEC_LINE_SCAN_LIMIT }) || spec,
    ORCHESTRATION_TASK_TITLE_MAX_LENGTH
  )
}

function normalizeSingleLine(value: string | null | undefined, maxLength: number): string {
  if (!value) {
    return ''
  }
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (!normalized) {
    return ''
  }
  if (normalized.length <= maxLength) {
    return normalized
  }
  const body = trimDanglingHighSurrogate(normalized.slice(0, maxLength - 3)).trimEnd()
  return `${body}...`
}

function trimDanglingHighSurrogate(value: string): string {
  if (value.length === 0) {
    return value
  }
  const lastCode = value.charCodeAt(value.length - 1)
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? value.slice(0, -1) : value
}
