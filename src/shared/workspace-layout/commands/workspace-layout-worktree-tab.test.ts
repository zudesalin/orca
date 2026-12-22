import { describe, expect, it } from 'vitest'

import { LayoutApplyParams } from '../../rpc-contract/workspace-layout/workspace-layout-params'
import type { LayoutCommand } from '../workspace-layout-command-types'
import { applyLayoutCommand } from '../workspace-layout-commands'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'
import { build, testContext, WS } from './workspace-layout-command.test-fixture'

type OpenWorktreeCommand = Extract<LayoutCommand, { type: 'openWorktreeTab' }>

const openWorktree = (
  targetWorkspaceId: string,
  extra: Partial<Omit<OpenWorktreeCommand, 'type' | 'workspace' | 'targetWorkspaceId'>> = {}
): OpenWorktreeCommand => ({
  type: 'openWorktreeTab',
  workspace: WS,
  targetWorkspaceId,
  ...extra
})

const tabs = (model: WorkspaceLayoutModel) => model.workspaces[WS]!.tabs

describe('openWorktreeTab', () => {
  it('opens an embedded worktree tab beside the existing tabs in the requested group', () => {
    const ctx = testContext()
    const opened = build(ctx, [
      { type: 'openRoomTab', workspace: WS, botGroupId: 'home-room' },
      openWorktree('worker-1', { tabId: 'worker-tab', createdAt: 1 })
    ])
    expect(opened.results[1]).toEqual({ tabId: 'worker-tab' })
    const [room, worktree] = tabs(opened.model)
    expect(room).toMatchObject({ kind: 'room', entityId: 'home-room' })
    expect(worktree).toMatchObject({
      id: 'worker-tab',
      kind: 'worktree',
      entityId: 'worker-1',
      createdAt: 1
    })
    expect(opened.model.workspaces[WS]!.groups[0]!.tabOrder).toEqual([room!.id, 'worker-tab'])
  })

  it('focuses the target already shown instead of adding a second tab under a new id', () => {
    const ctx = testContext()
    const first = build(ctx, [
      { type: 'openRoomTab', workspace: WS, botGroupId: 'home-room' },
      openWorktree('worker-1')
    ])
    const existingId = first.results[1]!.tabId!
    const reopened = applyLayoutCommand(
      first.model,
      openWorktree('worker-1', { tabId: 'another-id' }),
      ctx
    )
    expect(reopened.ok && reopened.result).toEqual({ tabId: existingId })
    expect(reopened.ok && tabs(reopened.model)).toHaveLength(2)
    const secondTarget = build(ctx, [openWorktree('worker-2')], first.model)
    expect(secondTarget.results[0]!.tabId).not.toBe(existingId)
    expect(tabs(secondTarget.model).filter((tab) => tab.kind === 'worktree')).toHaveLength(2)
  })

  it('honors placement and splits from the sender group', () => {
    const ctx = testContext()
    const first = build(ctx, [
      { type: 'openRoomTab', workspace: WS, botGroupId: 'home-room' },
      openWorktree('worker-1')
    ])
    const placed = build(ctx, [openWorktree('worker-2', { index: 0 })], first.model)
    const ids = tabs(placed.model).map((tab) => tab.id)
    expect(placed.model.workspaces[WS]!.groups[0]!.tabOrder).toEqual([
      placed.results[0]!.tabId,
      ...ids.filter((id) => id !== placed.results[0]!.tabId)
    ])
    const groupId = first.model.workspaces[WS]!.groups[0]!.id
    const split = build(
      ctx,
      [
        openWorktree('worker-3', {
          groupId: 'new-group',
          split: { besideGroupId: groupId, direction: 'right' }
        })
      ],
      first.model
    )
    expect(split.model.workspaces[WS]!.groups).toHaveLength(2)
    expect(
      split.model.workspaces[WS]!.groups.find((group) => group.id === 'new-group')?.tabOrder
    ).toEqual([split.results[0]!.tabId])
  })

  it('parses the wire command with its target workspace', () => {
    const parsed = LayoutApplyParams.parse({
      command: {
        type: 'openWorktreeTab',
        workspace: WS,
        tabId: 'worker-tab',
        targetWorkspaceId: 'worker-1',
        groupId: 'group-1'
      }
    })
    expect(parsed.command).toMatchObject({
      type: 'openWorktreeTab',
      workspace: WS,
      tabId: 'worker-tab',
      targetWorkspaceId: 'worker-1',
      groupId: 'group-1'
    })
  })
})
