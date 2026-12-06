import { describe, it, expect } from 'vitest'
import { pickResyncRaces } from '@/lib/season/resync'

const race = (round: number, status = 'complete') => ({ id: `r${round}`, round, status })

describe('pickResyncRaces', () => {
  it('picks complete races that still hold provisional results', () => {
    const races = [race(21), race(22), race(23)]
    expect(pickResyncRaces(races, new Set(['r23'])).map((r) => r.round)).toEqual([23])
  })
  it('ignores races whose results are already official', () => {
    expect(pickResyncRaces([race(22), race(23)], new Set()).map((r) => r.round)).toEqual([])
  })
  it('ignores races that are not complete yet (the normal sync handles those)', () => {
    expect(pickResyncRaces([race(23, 'drafting')], new Set(['r23']))).toEqual([])
  })
  it('caps at the most recent races, returned oldest first', () => {
    const races = [1, 2, 3, 4, 5].map((n) => race(n))
    const all = new Set(races.map((r) => r.id))
    expect(pickResyncRaces(races, all, 3).map((r) => r.round)).toEqual([3, 4, 5])
  })
})
