import { describe, it, expect, vi, beforeEach } from 'vitest'
import official from '../fixtures/jolpica-results.json'

// A recording fake of the Supabase client: every chain returns itself, awaiting it
// resolves to canned rows, and writes are recorded so a test can assert on them.
type Call = { table: string; op: string; payload?: unknown }
const calls: Call[] = []
let existingResults: { driver_id: string; finish_position: number; status: string }[] = []

function builder(table: string) {
  let op = 'select'
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const b: any = {
    select: () => b, eq: () => b, in: () => b, order: () => b, limit: () => b,
    upsert: (payload: unknown) => { op = 'upsert'; calls.push({ table, op, payload }); return b },
    insert: (payload: unknown) => { op = 'insert'; calls.push({ table, op, payload }); return b },
    update: (payload: unknown) => { op = 'update'; calls.push({ table, op, payload }); return b },
    delete: () => { op = 'delete'; calls.push({ table, op }); return b },
    maybeSingle: () => Promise.resolve({ data: table === 'races' ? { status: 'complete' } : null, error: null }),
    single: () => Promise.resolve({ data: { id: 'race-1' }, error: null }),
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) =>
      Promise.resolve({ data: table === 'results' && op === 'select' ? existingResults : [], error: null }).then(res, rej),
  }
  return b
}
vi.mock('@/lib/supabase/server', () => ({
  serverClient: () => ({ from: (t: string) => builder(t) }),
  serverClientForSchema: () => ({ from: (t: string) => builder(t) }),
}))

import { syncRound } from '@/lib/f1/sync'

function mockJolpica(resultsPosted: boolean) {
  const reply = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 404, json: async () => body, text: async () => '' })
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/results.json')) return reply(official, resultsPosted)
    if (url.endsWith('/qualifying.json')) return reply({}, false)
    if (/\/2026\/23\.json$/.test(url)) return reply({ MRData: { RaceTable: { Races: [{ raceName: 'Test Grand Prix', date: '2026-12-06' }] } } })
    return reply({}, false)
  }))
}
const resultWrites = () => calls.filter((c) => c.table === 'results' && c.op === 'upsert')

beforeEach(() => { calls.length = 0; existingResults = [] })

describe('syncRound officialOnly (autopilot re-check of a finished race)', () => {
  it('does nothing while Jolpica has not posted official results', async () => {
    mockJolpica(false)
    const out = await syncRound(2026, 23, { officialOnly: true })
    expect(out).toMatchObject({ officialOnly: true, official: false, wrote: false })
    expect(calls.filter((c) => c.op !== 'select')).toEqual([]) // no writes of any kind
  })

  it('NEVER overwrites a hand-entered result with a different official order', async () => {
    mockJolpica(true)
    // official has Verstappen P1; the commissioner entered him as P5 (e.g. a penalty fix)
    existingResults = [{ driver_id: 'max_verstappen', finish_position: 5, status: 'Manual' }]
    const out = await syncRound(2026, 23, { officialOnly: true })
    expect(out).toMatchObject({ official: true, wrote: false })
    expect(String((out as { reason?: string }).reason)).toMatch(/differs from a manual entry/)
    expect(resultWrites()).toEqual([])
  })

  it('writes the official order (provisional=false) when it matches the hand-entered one', async () => {
    mockJolpica(true)
    existingResults = [{ driver_id: 'max_verstappen', finish_position: 1, status: 'Manual' }]
    const out = await syncRound(2026, 23, { officialOnly: true })
    expect(out).toMatchObject({ wrote: true, provisional: false })
    const rows = resultWrites()[0].payload as { provisional: boolean }[]
    expect(rows.length).toBe(20)
    expect(rows.every((r) => r.provisional === false)).toBe(true)
  })

  it('replaces an OpenF1 provisional order (not Manual) with the official one', async () => {
    mockJolpica(true)
    existingResults = [{ driver_id: 'max_verstappen', finish_position: 7, status: 'Finished' }]
    const out = await syncRound(2026, 23, { officialOnly: true })
    expect(out).toMatchObject({ wrote: true })
    expect(resultWrites().length).toBe(1)
  })

  it('never touches qualifying in official-only mode', async () => {
    mockJolpica(true)
    await syncRound(2026, 23, { officialOnly: true })
    expect(calls.filter((c) => c.table === 'qualifying' && c.op !== 'select')).toEqual([])
  })
})
