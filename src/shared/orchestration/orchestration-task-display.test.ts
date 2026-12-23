import { describe, expect, it } from 'vitest'
import { buildOrchestrationTaskDisplayMetadata } from './orchestration-task-display'

describe('buildOrchestrationTaskDisplayMetadata', () => {
  it('derives a plain title from a Markdown spec', () => {
    const title = (spec: string) => buildOrchestrationTaskDisplayMetadata({ spec }).taskTitle
    expect(title('# Code review only: **check** the _parser_\n\nDetails')).toBe(
      'Code review only: check the parser'
    )
    expect(title('\n## \n> Fix `__init__` in [the loader](https://x.test/a_b_c)')).toBe(
      'Fix __init__ in the loader'
    )
    expect(title('**Fix `__init__` handling** and [`a_b`](https://x.test)')).toBe(
      'Fix __init__ handling and a_b'
    )
    expect(title(`Fix ${String.fromCharCode(1)}0${String.fromCharCode(2)} and \`cache\``)).toBe(
      'Fix 0 and cache'
    )
    expect(
      buildOrchestrationTaskDisplayMetadata({ spec: '# x', taskTitle: '# Kept' }).taskTitle
    ).toBe('# Kept')
  })

  it('gives a blank spec a distinct readable fallback title', () => {
    expect(
      buildOrchestrationTaskDisplayMetadata({
        spec: '   ',
        fallbackTitle: 'Worker task_abc123'
      })
    ).toEqual({ taskTitle: 'Worker task_abc123', displayName: 'Worker task_abc123' })
  })

  it('uses an explicit display name when the spec has no title of its own', () => {
    expect(
      buildOrchestrationTaskDisplayMetadata({
        spec: '   ',
        displayName: 'Nightly cleanup',
        fallbackTitle: 'Worker task_abc123'
      })
    ).toEqual({ taskTitle: 'Nightly cleanup', displayName: 'Nightly cleanup' })
  })

  it('keeps an explicit title over the display name and fallback', () => {
    expect(
      buildOrchestrationTaskDisplayMetadata({
        spec: 'Fix **login**',
        taskTitle: 'Login fix',
        displayName: 'Nightly cleanup',
        fallbackTitle: 'Worker task_abc123'
      })
    ).toEqual({ taskTitle: 'Login fix', displayName: 'Nightly cleanup' })
  })
})
