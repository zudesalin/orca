import { describe, expect, it } from 'vitest'
import {
  COMPUTER_SYNC_KINDS,
  COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE,
  COMPUTER_SYNC_PROTOCOL_VERSION,
  computerSyncKindForKey,
  type ComputerSyncExchangeParams,
  type ComputerSyncKind,
  type SyncRecord
} from '../../shared/computer-sync/computer-sync-protocol'
import { canonicalJson, toWireRecord, wireRecordHash } from './sync-record'
import { applyPending } from './sync-apply'
import { applyExchangeResult, handleExchange, prepareExchangeRequest } from './sync-exchange'
import { mergeIncoming, reconcileLocal, snapshotMap } from './sync-engine'
import { freshComputerSyncState, type ComputerSyncState } from './sync-state'
import type { ComputerSyncAdapter, SnapshotRecord, SyncApplyResult } from './sync-adapter'

type Fixture = {
  state: ComputerSyncState
  data: Map<string, unknown>
  adapters: Map<ComputerSyncKind, ComputerSyncAdapter>
  adapterFor(kind: ComputerSyncKind): ComputerSyncAdapter
}

function fixture(deviceId: string, deviceName: string): Fixture {
  const data = new Map<string, unknown>()
  const adapters = new Map<ComputerSyncKind, ComputerSyncAdapter>()
  const makeAdapter = (adapterKind: ComputerSyncKind): ComputerSyncAdapter => ({
    kind: adapterKind,
    async snapshot(): Promise<SnapshotRecord[]> {
      return [...data.entries()]
        .filter(([key]) => computerSyncKindForKey(key) === adapterKind)
        .map(([key, payload]) => ({ key, kind: adapterKind, payload }))
    },
    async apply(record): Promise<SyncApplyResult> {
      if (record.kind !== adapterKind) {
        return 'skipped'
      }
      if (record.deleted) {
        data.delete(record.key)
        return 'removed'
      }
      data.set(record.key, record.payload)
      return 'applied'
    }
  })
  const adapterFor = (adapterKind: ComputerSyncKind): ComputerSyncAdapter => {
    let adapter = adapters.get(adapterKind)
    if (!adapter) {
      adapter = makeAdapter(adapterKind)
      adapters.set(adapterKind, adapter)
    }
    return adapter
  }
  for (const kind of COMPUTER_SYNC_KINDS) {
    adapterFor(kind)
  }
  return {
    state: freshComputerSyncState(deviceId, deviceName),
    data,
    adapters,
    adapterFor
  }
}

async function settle(target: Fixture, now: number): Promise<void> {
  await applyPending(target.state, target.adapters, now)
  const snapshot = new Map<string, { kind: ComputerSyncKind; payload: unknown }>()
  for (const adapter of target.adapters.values()) {
    for (const record of await adapter.snapshot()) {
      snapshot.set(record.key, { kind: record.kind, payload: record.payload })
    }
  }
  reconcileLocal(target.state, snapshot, now)
}

async function handshake(a: Fixture, b: Fixture, now: number): Promise<void> {
  exchange(a, b, now)
  await settle(b, now)
  await settle(a, now)
  exchange(b, a, now + 1)
  await settle(a, now + 1)
  await settle(b, now + 1)
}

function exchange(
  from: Fixture,
  to: Fixture,
  now: number,
  toPeerName = to.state.deviceName
): { request: ComputerSyncExchangeParams; result: ReturnType<typeof handleExchange> } {
  const prepared = prepareExchangeRequest(from.state, 'env-peer', toPeerName, now)
  const result = handleExchange(to.state, prepared.params, now)
  applyExchangeResult(from.state, 'env-peer', prepared, result, now)
  return { request: prepared.params, result }
}

const botPayload = (
  name: string,
  extra: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id: 'bot-1',
  name,
  folder: 'bot-one',
  agent: 'claude',
  avatar: 'mascot:L1',
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 2,
  ...extra
})

function reconcileFixture(target: Fixture, kind: ComputerSyncKind, now: number): void {
  const snapshot = new Map<string, { kind: ComputerSyncKind; payload: unknown }>()
  for (const [key, payload] of target.data) {
    snapshot.set(key, { kind, payload })
  }
  reconcileLocal(target.state, snapshot, now)
}

describe('computer sync engine', () => {
  it('does an initial full sync in both directions and then goes quiet', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('Alpha'))
    b.data.set('bot:bot-2', botPayload('Beta', { id: 'bot-2', folder: 'bot-two' }))
    reconcileFixture(a, 'bot', 1_000)
    reconcileFixture(b, 'bot', 1_000)

    const first = exchange(a, b, 2_000)
    expect(first.request.full).toBe(true)
    expect(first.request.records).toHaveLength(1)
    expect(first.result.records.map((record) => record.key)).toEqual(['bot:bot-2'])
    expect(first.result.stats.received).toBe(1)
    expect(first.result.stats.accepted).toBe(1)
    await settle(b, 2_000)
    await settle(a, 2_000)

    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Alpha'))
    expect(a.data.get('bot:bot-2')).toEqual(botPayload('Beta', { id: 'bot-2', folder: 'bot-two' }))
    expect(a.state.records['bot:bot-2']?.localPresent).toBe(true)
    expect(a.state.peers['env-peer']?.syncedOnce).toBe(true)
    expect(b.state.records['bot:bot-1']?.localPresent).toBe(true)

    const quiet = exchange(a, b, 3_000)
    expect(quiet.request.full).toBe(false)
    expect(quiet.request.records).toHaveLength(0)
    expect(quiet.result.records).toHaveLength(0)
  })

  it('propagates an incremental edit from either side without echoing it back', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('Original'))
    reconcileFixture(a, 'bot', 1_000)
    await handshake(a, b, 2_000)
    const afterInitial = {
      aVersion: a.state.records['bot:bot-1']?.version,
      bSeq: b.state.changeSeq
    }

    // A edits.
    a.data.set('bot:bot-1', botPayload('Edited on A'))
    reconcileFixture(a, 'bot', 5_000)
    const fromA = exchange(a, b, 5_000)
    expect(fromA.request.records).toHaveLength(1)
    expect(fromA.request.full).toBe(false)
    await settle(b, 5_000)
    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Edited on A'))
    expect(b.state.records['bot:bot-1']?.originDeviceId).toBe('dev-a')
    expect(afterInitial.bSeq).toBeLessThan(b.state.changeSeq)

    // B has no echo for A; A may re-send the same version once until B's next answer advances its cursor.
    const backToA = exchange(b, a, 6_000)
    expect(backToA.request.records).toHaveLength(0)
    expect(
      backToA.result.records.every((record) => record.hash === a.state.records['bot:bot-1']?.hash)
    ).toBe(true)
    expect(a.state.records['bot:bot-1']?.version).toEqual(b.state.records['bot:bot-1']?.version)
    const quietAgain = exchange(b, a, 6_500)
    expect(quietAgain.request.records).toHaveLength(0)
    expect(quietAgain.result.records).toHaveLength(0)

    // B edits and sends it to A.
    b.data.set('bot:bot-1', botPayload('Edited on B'))
    reconcileFixture(b, 'bot', 7_000)
    const fromB = exchange(b, a, 7_000)
    expect(fromB.request.records).toHaveLength(1)
    await settle(a, 7_000)
    expect(a.data.get('bot:bot-1')).toEqual(botPayload('Edited on B'))
    expect(afterInitial.aVersion).not.toEqual(a.state.records['bot:bot-1']?.version)
  })

  it('resolves concurrent edits by hybrid logical clock, newest wins on both sides', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('Base'))
    reconcileFixture(a, 'bot', 1_000)
    await handshake(a, b, 2_000)

    a.data.set('bot:bot-1', botPayload('Older edit on A'))
    reconcileFixture(a, 'bot', 5_000)
    b.data.set('bot:bot-1', botPayload('Newer edit on B'))
    reconcileFixture(b, 'bot', 9_000)

    // A pulls first: B keeps its newer version and returns it as an override; A accepts it.
    const first = exchange(a, b, 9_500)
    const aRecord = first.request.records[0]
    expect(aRecord).toBeDefined()
    expect(first.result.stats.conflicts).toBe(1)
    expect(first.result.records.map((record) => record.key)).toEqual(['bot:bot-1'])
    await settle(a, 9_500)
    expect(a.data.get('bot:bot-1')).toEqual(botPayload('Newer edit on B'))
    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Newer edit on B'))
    await settle(b, 9_500)
    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Newer edit on B'))

    // A's stale edit is not sent back as a regression.
    const second = exchange(a, b, 10_000)
    expect(second.request.records).toHaveLength(0)
    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Newer edit on B'))
  })

  it('breaks an equal-clock hash tie the same way on both computers', () => {
    const version = { t: 10, c: 0, d: 'shared-device' }
    const make = (payload: Record<string, unknown>): SyncRecord => {
      const record: SyncRecord = {
        key: 'bot:bot-1',
        kind: 'bot',
        version,
        hash: wireRecordHash({ key: 'bot:bot-1', kind: 'bot', payload }),
        payload
      }
      return record
    }
    const leftRecord = make(botPayload('Left'))
    const rightRecord = make(botPayload('Right'))
    const winner = leftRecord.hash > rightRecord.hash ? leftRecord : rightRecord
    const loser = winner === leftRecord ? rightRecord : leftRecord

    const state = freshComputerSyncState('dev-a', 'A')
    const result = mergeIncoming(state, [loser], 'dev-b', 1_000)
    acceptStored(state, winner)
    const tie = mergeIncoming(state, [loser], 'dev-b', 1_000)
    expect(tie.conflicts).toBe(1)
    expect(tie.accepted).toBe(0)
    expect(tie.overrides[0]?.hash).toBe(winner.hash)
    expect(result.accepted).toBe(1)
  })

  it('propagates deletions as tombstones and never resurrects them', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('To delete'))
    reconcileFixture(a, 'bot', 1_000)
    await handshake(a, b, 2_000)
    expect(b.state.records['bot:bot-1']?.localPresent).toBe(true)

    a.data.delete('bot:bot-1')
    reconcileFixture(a, 'bot', 2_000)
    expect(a.state.records['bot:bot-1']?.deleted).toBe(true)
    expect(a.state.records['bot:bot-1']?.payload).toBeUndefined()

    const deleteToB = exchange(a, b, 2_000)
    expect(deleteToB.request.records[0]?.deleted).toBe(true)
    await settle(b, 2_000)
    expect(b.data.has('bot:bot-1')).toBe(false)
    expect(b.state.records['bot:bot-1']?.deleted).toBe(true)
    expect(b.state.records['bot:bot-1']?.localPresent).toBe(false)

    // B reconciling its now-empty data does not create a second deletion; the tombstone may be
    // re-delivered once as a duplicate no-op, never as a new version.
    const backToA = exchange(b, a, 3_000)
    expect(backToA.request.records).toHaveLength(0)
    expect(backToA.result.records.every((record) => record.deleted === true)).toBe(true)
    expect(a.state.records['bot:bot-1']?.deleted).toBe(true)
    expect(b.state.records['bot:bot-1']?.deleted).toBe(true)
    expect(b.state.records['bot:bot-1']?.version).toEqual(a.state.records['bot:bot-1']?.version)
    const quietAgain = exchange(b, a, 3_500)
    expect(quietAgain.request.records).toHaveLength(0)
    expect(quietAgain.result.records).toHaveLength(0)
  })

  it('allows a deleted key to be recreated with a newer version', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('V1'))
    reconcileFixture(a, 'bot', 1_000)
    await handshake(a, b, 2_000)

    a.data.delete('bot:bot-1')
    reconcileFixture(a, 'bot', 2_000)
    exchange(a, b, 2_000)
    await settle(b, 2_000)

    a.data.set('bot:bot-1', botPayload('Reborn'))
    reconcileFixture(a, 'bot', 3_000)
    const recreated = exchange(a, b, 3_000)
    expect(recreated.request.records[0]?.deleted).toBeUndefined()
    await settle(b, 3_000)
    expect(b.data.get('bot:bot-1')).toEqual(botPayload('Reborn'))
  })

  it('retries an unmapped record until its local parent data exists', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot-home:bot-1:SOUL.md', { text: '# Soul' })
    reconcileFixture(a, 'bot-home', 1_000)
    // B's adapter cannot apply yet.
    const results: SyncApplyResult[] = ['unmapped', 'applied']
    const adapter: ComputerSyncAdapter = {
      kind: 'bot-home',
      snapshot: async () =>
        [...b.data.entries()]
          .filter(([key]) => key.startsWith('bot-home:'))
          .map(([key, payload]) => ({ key, kind: 'bot-home', payload })),
      apply: async (record) => {
        const next = results.shift() ?? 'applied'
        if (next === 'applied' && !record.deleted) {
          b.data.set(record.key, record.payload)
        }
        return next
      }
    }
    const prepared = prepareExchangeRequest(a.state, 'env-peer', 'B', 2_000)
    const result = handleExchange(b.state, prepared.params, 2_000)
    applyExchangeResult(a.state, 'env-peer', prepared, result, 2_000)

    await applyPending(b.state, new Map([[adapter.kind, adapter]]), 2_000)
    expect(b.state.records['bot-home:bot-1:SOUL.md']?.unmapped).toBe(true)
    expect(b.state.records['bot-home:bot-1:SOUL.md']?.pendingApply).toBe(false)
    // Reconciling an empty snapshot must not tombstone an unmapped record.
    reconcileLocal(b.state, new Map(), 2_500)
    expect(b.state.records['bot-home:bot-1:SOUL.md']?.deleted).toBeUndefined()

    // Retry happens automatically on the next cycle.
    b.state.records['bot-home:bot-1:SOUL.md']!.pendingApply = true
    await applyPending(b.state, new Map([[adapter.kind, adapter]]), 3_000)
    expect(b.state.records['bot-home:bot-1:SOUL.md']?.localPresent).toBe(true)
    expect(b.data.get('bot-home:bot-1:SOUL.md')).toEqual({ text: '# Soul' })

    const beforeSeq = b.state.changeSeq
    reconcileLocal(b.state, snapshotMap(await adapter.snapshot()), 3_500)
    expect(b.state.changeSeq).toBe(beforeSeq)
  })

  it('does not bounce changes back and forth between two synced computers', async () => {
    const a = fixture('dev-a', 'Computer A')
    const b = fixture('dev-b', 'Computer B')
    a.data.set('bot:bot-1', botPayload('One'))
    reconcileFixture(a, 'bot', 1_000)
    await handshake(a, b, 2_000)

    for (let round = 0; round < 4; round += 1) {
      const aToB = exchange(a, b, 10_000 + round * 1_000)
      const bToA = exchange(b, a, 10_000 + round * 1_000)
      expect(aToB.request.records).toHaveLength(0)
      expect(bToA.request.records).toHaveLength(0)
      expect(aToB.result.records).toHaveLength(0)
      expect(bToA.result.records).toHaveLength(0)
      await settle(a, 10_000 + round * 1_000)
      await settle(b, 10_000 + round * 1_000)
    }
    expect(a.state.records['bot:bot-1']?.version).toEqual(b.state.records['bot:bot-1']?.version)
  })

  it('never echoes a record received in the same exchange', () => {
    const a = freshComputerSyncState('dev-a', 'A')
    const b = freshComputerSyncState('dev-b', 'B')
    const payload = botPayload('From A')
    const version = { t: 5_000, c: 0, d: 'dev-a' }
    const record: SyncRecord = {
      key: 'bot:bot-1',
      kind: 'bot',
      version,
      hash: wireRecordHash({ key: 'bot:bot-1', kind: 'bot', payload }),
      payload
    }
    reconcileLocal(a, new Map([['bot:bot-1', { kind: 'bot', payload }]]), 5_000)
    a.records['bot:bot-1']!.version = version

    const params: ComputerSyncExchangeParams = {
      protocolVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
      deviceId: 'dev-a',
      deviceName: 'A',
      since: 0,
      full: true,
      records: [record]
    }
    const result = handleExchange(b, params, 6_000)
    expect(result.stats.accepted).toBe(1)
    expect(result.records).toHaveLength(0)
    expect(() => handleExchange(b, { ...params, deviceId: 'dev-b' }, 6_000)).toThrow(
      /computer_sync_loop/u
    )
  })

  it('rejects records with a bad hash, wrong kind, missing payload or oversized payload', () => {
    const state = freshComputerSyncState('dev-b', 'B')
    const goodPayload = botPayload('ok')
    const valid: SyncRecord = {
      key: 'bot:bot-1',
      kind: 'bot',
      version: { t: 1, c: 0, d: 'dev-a' },
      hash: wireRecordHash({ key: 'bot:bot-1', kind: 'bot', payload: goodPayload }),
      payload: goodPayload
    }
    const oversized = { ...botPayload('big'), description: 'x'.repeat(600 * 1024) }
    const records: SyncRecord[] = [
      { ...valid, key: 'bot:bad-hash', hash: '0'.repeat(64) },
      { ...valid, key: 'bot:wrong-prefix', kind: 'setting' },
      {
        key: 'bot:no-payload',
        kind: 'bot',
        version: valid.version,
        hash: wireRecordHash({ key: 'bot:no-payload', kind: 'bot', payload: null })
      },
      {
        key: 'bot:too-big',
        kind: 'bot',
        version: valid.version,
        hash: wireRecordHash({ key: 'bot:too-big', kind: 'bot', payload: oversized }),
        payload: oversized
      }
    ]
    const result = mergeIncoming(state, records, 'dev-a', 2_000)
    expect(result.rejected).toBe(4)
    expect(result.accepted).toBe(0)
    expect(Object.keys(state.records)).toHaveLength(0)
  })

  it('pages large histories with the cursor so another computer receives every record', () => {
    const a = freshComputerSyncState('dev-a', 'A')
    const b = freshComputerSyncState('dev-b', 'B')
    const total = COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE + 5
    const snapshot = new Map<string, { kind: ComputerSyncKind; payload: unknown }>()
    for (let index = 0; index < total; index += 1) {
      snapshot.set(`setting:key-${index}`, { kind: 'setting', payload: { value: index } })
    }
    reconcileLocal(a, snapshot, 1_000)
    let since = 0
    let full = true
    let received = 0
    let pages = 0
    for (;;) {
      const params: ComputerSyncExchangeParams = {
        protocolVersion: COMPUTER_SYNC_PROTOCOL_VERSION,
        deviceId: b.deviceId,
        since,
        full,
        records: []
      }
      const result = handleExchange(a, params, 2_000 + pages)
      received += result.records.length
      pages += 1
      if (
        result.records.length < COMPUTER_SYNC_MAX_RECORDS_PER_EXCHANGE &&
        result.cursor === a.changeSeq
      ) {
        break
      }
      expect(result.cursor).toBeGreaterThanOrEqual(since)
      since = result.cursor
      full = false
      expect(pages).toBeLessThan(10)
    }
    expect(pages).toBe(2)
    expect(received).toBe(total)
  })

  it('keeps record payloads canonical regardless of object key order', () => {
    const left = canonicalJson({ b: 1, a: { d: 2, c: [1, { z: 1, y: 2 }] } })
    const right = canonicalJson({ a: { c: [1, { y: 2, z: 1 }], d: 2 }, b: 1 })
    expect(left).toBe(right)
    expect(
      toWireRecord({
        key: 'bot:x',
        kind: 'bot',
        version: { t: 1, c: 0, d: 'd' },
        hash: wireRecordHash({ key: 'bot:x', kind: 'bot', payload: { b: 1, a: 2 } }),
        payload: { b: 1, a: 2 },
        changeSeq: 1,
        originDeviceId: 'd',
        localPresent: true,
        pendingApply: false,
        updatedAt: 1
      }).payload
    ).toEqual({ b: 1, a: 2 })
  })
})

function acceptStored(state: ComputerSyncState, record: SyncRecord): void {
  reconcileLocal(state, new Map([[record.key, { kind: record.kind, payload: record.payload }]]), 1)
  const stored = state.records[record.key]
  if (stored) {
    stored.version = record.version
    stored.hash = record.hash
    stored.originDeviceId = record.version.d
  }
}
