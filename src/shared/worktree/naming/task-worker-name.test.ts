import { describe, expect, it } from 'vitest'
import { resolveTaskWorkerName } from './task-worker-name'

describe('resolveTaskWorkerName', () => {
  it('builds a readable slug from an English task title', () => {
    expect(
      resolveTaskWorkerName({
        taskTitle: 'Fix bot sync session count',
        taskDisplayName: 'Other label',
        spec: 'Some unrelated spec'
      })
    ).toEqual({ name: 'fix-bot-sync-session-count', nameWasGenerated: true })
  })

  it('translates Chinese task keywords and keeps English identifiers', () => {
    expect(resolveTaskWorkerName({ taskTitle: '修复单 bot 同步预览会话为 0' })).toEqual({
      name: 'fix-bot-sync-session-count',
      nameWasGenerated: true
    })
  })

  it('uses the first plain line of a spec when no title is given', () => {
    expect(resolveTaskWorkerName({ spec: '# Add preview retry\n\nDetails here.' }).name).toBe(
      'add-preview-retry'
    )
  })

  it('keeps an explicit name as given', () => {
    expect(resolveTaskWorkerName({ name: 'MyCustom_Name', taskTitle: 'Fix bot sync' })).toEqual({
      name: 'MyCustom_Name',
      nameWasGenerated: false
    })
  })

  it('adds a numeric suffix when the derived name is already taken', () => {
    expect(
      resolveTaskWorkerName(
        { taskTitle: 'Fix bot sync session count' },
        {
          taken: ['fix-bot-sync-session-count', 'FIX-BOT-SYNC-SESSION-COUNT-2']
        }
      ).name
    ).toBe('fix-bot-sync-session-count-3')
  })

  it('sanitizes illegal characters into a path-safe slug', () => {
    const name = resolveTaskWorkerName({ taskTitle: '  Fix: bot/sync @session_count!!  ' }).name
    expect(name).toBe('fix-bot-sync-session-count')
    expect(name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  })

  it('falls back to a stable default when the task has no title text', () => {
    expect(resolveTaskWorkerName({}).name).toBe('worker-task')
    expect(resolveTaskWorkerName({ taskTitle: '   ' }).name).toBe('worker-task')
  })

  it('falls back to English identifiers from the spec for an unrecognized title', () => {
    expect(
      resolveTaskWorkerName({
        taskTitle: '甲乙丙丁戊己',
        spec: '甲乙丙丁戊己\nUpdate src/main/feature-flags.ts details.'
      }).name
    ).toBe('feature-flags')
  })
})
