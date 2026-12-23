import { describe, expect, it } from 'vitest'
import { workerIdentityName, workerTaskTitle } from './worker-identity'

describe('worker task titles', () => {
  it('gives a task with a blank spec a stable readable title from its id', () => {
    const first = workerTaskTitle({
      id: 'task_first',
      spec: '   ',
      task_title: null,
      display_name: null
    })
    const second = workerTaskTitle({
      id: 'task_second',
      spec: '   ',
      task_title: null,
      display_name: null
    })
    expect(first).toBe('Worker task_first')
    expect(second).toBe('Worker task_second')
    expect(first).not.toBe(second)
  })

  it('keeps an explicit task title or display name over the fallback', () => {
    expect(
      workerTaskTitle({
        id: 'task_explicit',
        spec: '',
        task_title: 'Fix login',
        display_name: 'Login repair'
      })
    ).toBe('Fix login')
    expect(
      workerTaskTitle({
        id: 'task_display',
        spec: '   ',
        task_title: null,
        display_name: 'Nightly cleanup'
      })
    ).toBe('Nightly cleanup')
  })

  it('never leaves a worker unnamed once the agent is gone', () => {
    expect(workerIdentityName({ title: 'Worker task_first', agent: null })).toBe(
      'Worker task_first'
    )
  })
})
