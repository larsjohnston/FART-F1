import { describe, it, expect } from 'vitest'
import { weeklyWinsByPlayer, rankStandings, seasonChampions } from '@/lib/season'

const ids = ['a', 'b', 'c']
const row = (id: string, points: number) => ({ id, points })

describe('weeklyWinsByPlayer', () => {
  it('counts the lowest weekly total as the win, ties share it', () => {
    const wins = weeklyWinsByPlayer([{ pts: { a: 40, b: 50, c: 60 } }, { pts: { a: 50, b: 50, c: 60 } }], ids)
    // week 1: a wins. week 2: a and b tie on 50 and share the win.
    expect(wins).toEqual({ a: 2, b: 1, c: 0 })
  })
  it('skips all-zero (unplayed) weeks', () => {
    expect(weeklyWinsByPlayer([{ pts: { a: 0, b: 0, c: 0 } }, { pts: { a: 10, b: 20, c: 30 } }], ids)).toEqual({ a: 1, b: 0, c: 0 })
  })
})

describe('rankStandings', () => {
  it('orders by points, then by more weekly wins', () => {
    const out = rankStandings([row('a', 100), row('b', 100), row('c', 90)], { a: 2, b: 5, c: 0 })
    expect(out.map(r => r.id)).toEqual(['c', 'b', 'a'])
  })
  it('points beat wins', () => {
    expect(rankStandings([row('a', 101), row('b', 100)], { a: 9, b: 0 }).map(r => r.id)).toEqual(['b', 'a'])
  })
})

describe('seasonChampions', () => {
  it('level on points: the one with more weekly wins takes the title alone', () => {
    const ranked = rankStandings([row('spenny', 996), row('lats', 996), row('horny', 998)], { spenny: 3, lats: 6, horny: 4 })
    expect(seasonChampions(ranked, { spenny: 3, lats: 6, horny: 4 })).toEqual(['lats'])
  })
  it('level on points AND wins: the title is shared', () => {
    const wins = { a: 4, b: 4, c: 1 }
    expect(seasonChampions(rankStandings([row('a', 50), row('b', 50), row('c', 60)], wins), wins).sort()).toEqual(['a', 'b'])
  })
  it('a clear leader holds the title alone', () => {
    expect(seasonChampions([row('a', 10), row('b', 20)], { a: 0, b: 9 })).toEqual(['a'])
  })
  it('empty table has no champion', () => {
    expect(seasonChampions([], {})).toEqual([])
  })
})
