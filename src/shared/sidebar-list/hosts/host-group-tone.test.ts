import { describe, expect, it } from 'vitest'
import {
  HOST_GROUP_TONES,
  HOST_GROUP_UNKNOWN_TONE,
  UNKNOWN_HOST_GROUP_ID,
  botHostGroupCollapseKey,
  hostGroupTone
} from './host-group-tone'

describe('hostGroupTone', () => {
  it('gives this computer a fixed blue tint and unknown hosts the neutral tone', () => {
    expect(hostGroupTone('local')).toBe('blue')
    expect(hostGroupTone(UNKNOWN_HOST_GROUP_ID)).toBe(HOST_GROUP_UNKNOWN_TONE)
    expect(hostGroupTone(null)).toBe(HOST_GROUP_UNKNOWN_TONE)
    expect(hostGroupTone('not-a-host')).toBe(HOST_GROUP_UNKNOWN_TONE)
  })

  it('keeps a remote host on one palette entry across encodings', () => {
    const first = hostGroupTone('ssh:box')
    expect(first).toBe(hostGroupTone('ssh:box'))
    expect(first).toBe(hostGroupTone('ssh:%62ox'))
    expect(first).not.toBe('blue')
    expect(HOST_GROUP_TONES).toContain(first)
  })

  it('spreads different hosts across the remote palette', () => {
    const tones = new Set(
      ['runtime:m4', 'runtime:linux', 'ssh:202', 'ssh:zzz', 'ssh:alpha', 'runtime:beta'].map(
        hostGroupTone
      )
    )
    expect(tones.size).toBeGreaterThan(1)
    for (const tone of tones) {
      expect(tone).not.toBe('blue')
      expect(tone).not.toBe(HOST_GROUP_UNKNOWN_TONE)
    }
  })

  it('namespaces bot host collapse keys away from project host keys', () => {
    expect(botHostGroupCollapseKey('local')).toBe('bot-host:local')
    expect(botHostGroupCollapseKey('ssh:202')).toBe('bot-host:ssh:202')
  })
})
