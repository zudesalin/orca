import { describe, expect, it } from 'vitest'
import { botHostGroupCollapseKey, hostGroupTone } from '../sidebar-list/hosts/host-group-tone'
import { buildBotHostDisplayRows, botHostGroupIdsFromEntries } from './bot-host-groups'

type Entry =
  | { kind: 'bot'; id: string; bot: { hostId: string }; home: string }
  | { kind: 'group'; id: string; group: { hostId: string }; home: string }

const bot = (id: string, hostId: string): Entry => ({
  kind: 'bot',
  id: `${hostId}/${id}`,
  bot: { hostId },
  home: `fw-${id}`
})
const group = (id: string, hostId: string): Entry => ({
  kind: 'group',
  id: `${hostId}/${id}`,
  group: { hostId },
  home: `fw-${id}`
})
const folder = (id: string, folded: boolean, members: Entry[]) => ({
  kind: 'folder' as const,
  id: `folder:${id}`,
  folder: { id, folded },
  members
})

describe('buildBotHostDisplayRows', () => {
  it('splits rows into host sections in first-appearance order with stable tones and counts', () => {
    const rows: Entry[] = [
      bot('a', 'local'),
      bot('b', 'ssh:202'),
      bot('c', 'local'),
      bot('d', 'ssh:202'),
      bot('e', 'ssh:box')
    ]
    const result = buildBotHostDisplayRows(rows, { collapsedKeys: new Set() })
    expect(
      result.map((row) => [row.kind, row.id, row.kind === 'host-header' ? row.count : null])
    ).toEqual([
      ['host-header', 'host-header:local', 2],
      ['host-entry', 'local/a', null],
      ['host-entry', 'local/c', null],
      ['host-header', 'host-header:ssh:202', 2],
      ['host-entry', 'ssh:202/b', null],
      ['host-entry', 'ssh:202/d', null],
      ['host-header', 'host-header:ssh:box', 1],
      ['host-entry', 'ssh:box/e', null]
    ])
    const headers = result.filter((row) => row.kind === 'host-header')
    expect(headers.map((header) => header.tone)).toEqual([
      'blue',
      hostGroupTone('ssh:202'),
      hostGroupTone('ssh:box')
    ])
    expect(result[0]).toMatchObject({ cardPosition: 'start', collapsed: false })
    expect(result[1]).toMatchObject({ cardPosition: 'middle', sourceIndex: 0, tone: 'blue' })
    expect(result[2]).toMatchObject({ cardPosition: 'end', sourceIndex: 2 })
    expect(result[7]).toMatchObject({ cardPosition: 'end' })
  })

  it('puts missing or invalid host ids into an explicit unknown group after real hosts', () => {
    const invalid = { kind: 'bot', id: 'oops/1', bot: { hostId: '' }, home: 'fw' } as Entry
    const malformed = { kind: 'bot', id: 'oops/2', bot: { hostId: 'nope' }, home: 'fw' } as Entry
    const result = buildBotHostDisplayRows([invalid, bot('a', 'local'), malformed], {
      collapsedKeys: new Set()
    })
    expect(result.map((row) => row.kind)).toEqual([
      'host-header',
      'host-entry',
      'host-header',
      'host-entry',
      'host-entry'
    ])
    const unknown = result[2]!
    expect(unknown).toMatchObject({
      kind: 'host-header',
      hostGroupId: 'unknown',
      hostId: null,
      count: 2,
      tone: 'slate'
    })
  })

  it('collapses a host section to its header and keeps collapsed state per host', () => {
    const rows = [bot('a', 'local'), bot('b', 'ssh:202'), bot('c', 'local')]
    const result = buildBotHostDisplayRows(rows, {
      collapsedKeys: new Set([botHostGroupCollapseKey('local')])
    })
    expect(result.map((row) => row.id)).toEqual([
      'host-header:local',
      'host-header:ssh:202',
      'ssh:202/b'
    ])
    expect(result[0]).toMatchObject({ collapsed: true, cardPosition: 'single', count: 2 })
    expect(result[1]).toMatchObject({ collapsed: false, cardPosition: 'start' })
    expect(result[2]).toMatchObject({ cardPosition: 'end' })
  })

  it('keeps folded folder rows in their primary host with member counts', () => {
    const members = [bot('a', 'ssh:202'), bot('b', 'ssh:202')]
    const result = buildBotHostDisplayRows([folder('ops', true, members)], {
      collapsedKeys: new Set()
    })
    expect(result.map((row) => [row.kind, row.id])).toEqual([
      ['host-header', 'host-header:ssh:202'],
      ['host-entry', 'folder:ops']
    ])
    expect(result[0]).toMatchObject({ count: 2, mixedHosts: false })
    expect(result[1]).toMatchObject({ cardPosition: 'end', mixedHosts: false, sourceIndex: 0 })
  })

  it('assigns an expanded mixed-host folder to its first host and marks it', () => {
    const members = [bot('a', 'local'), bot('b', 'ssh:202')]
    const rows = [folder('mixed', false, members), ...members]
    const result = buildBotHostDisplayRows(rows, { collapsedKeys: new Set() })
    expect(result.map((row) => [row.kind, row.id])).toEqual([
      ['host-header', 'host-header:local'],
      ['host-entry', 'folder:mixed'],
      ['host-entry', 'local/a'],
      ['host-entry', 'ssh:202/b']
    ])
    expect(result[0]).toMatchObject({ count: 2, mixedHosts: true })
    expect(result[1]).toMatchObject({ mixedHosts: true, sourceIndex: 0 })
    expect(result[2]).toMatchObject({ mixedHosts: false, sourceIndex: 1 })
    expect(result[3]).toMatchObject({ cardPosition: 'end', sourceIndex: 2 })
  })

  it('filters strictly by selected host, hides empty groups and trims folder members', () => {
    const mixedMembers = [bot('a', 'local'), bot('b', 'ssh:202')]
    const rows = [folder('mixed', false, mixedMembers), ...mixedMembers, group('room', 'local')]
    const result = buildBotHostDisplayRows(rows, {
      collapsedKeys: new Set(),
      selectedHostId: 'ssh:202'
    })
    expect(result.map((row) => [row.kind, row.id])).toEqual([
      ['host-header', 'host-header:ssh:202'],
      ['host-entry', 'folder:mixed'],
      ['host-entry', 'ssh:202/b']
    ])
    expect(result[0]).toMatchObject({ count: 1, hostGroupId: 'ssh:202' })
    const folderEntry = result[1]!
    expect(
      folderEntry.kind === 'host-entry' &&
        folderEntry.entry.kind === 'folder' &&
        folderEntry.entry.members.map((member) => member.id)
    ).toEqual(['ssh:202/b'])
  })

  it('lists known host ids in order and omits unknown hosts', () => {
    const rows: Entry[] = [bot('a', 'ssh:202'), bot('b', 'local'), group('r', 'ssh:202')]
    expect(botHostGroupIdsFromEntries(rows)).toEqual(['ssh:202', 'local'])
    expect(
      botHostGroupIdsFromEntries([
        ...rows,
        { kind: 'bot', id: 'x/y', bot: { hostId: 'bad' }, home: '' } as Entry
      ])
    ).toEqual(['ssh:202', 'local'])
  })
})
