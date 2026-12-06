import { describe, it, expect } from 'vitest'
import { isStale, canAutoReload } from '@/lib/version'

describe('isStale', () => {
  it('is stale only when the server runs a different build', () => {
    expect(isStale('abc123', 'def456')).toBe(true)
    expect(isStale('abc123', 'abc123')).toBe(false)
  })
  it('never calls dev builds or an unknown server id stale', () => {
    expect(isStale('dev', 'abc123')).toBe(false)
    expect(isStale('abc123', 'dev')).toBe(false)
    expect(isStale('abc123', '')).toBe(false)
    expect(isStale('abc123', null)).toBe(false)
    expect(isStale('abc123', undefined)).toBe(false)
  })
})

describe('canAutoReload', () => {
  it('allows the first reload', () => {
    expect(canAutoReload(null, 1_000_000)).toBe(true)
  })
  it('blocks a second reload inside the gap, allows it after', () => {
    expect(canAutoReload(1_000_000, 1_030_000)).toBe(false)
    expect(canAutoReload(1_000_000, 1_060_000)).toBe(true)
  })
})
