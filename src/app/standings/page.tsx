'use client'
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { supabase } from '@/lib/supabase/client'
import { scoreRace, addToCumulative, rankDraftedPoints } from '@/lib/scoring/score'
import { championshipRank } from '@/lib/standings'
import { CURRENT_SEASON, SUPABASE_SCHEMA, SHOW_BEER_TAB, SHOW_PAYOUTS, WEEKLY_PAYOUTS } from '@/lib/config'
import PlayerAvatar from '@/components/PlayerAvatar'
import Loading from '@/components/Loading'

interface SeasonRow { id: string; name: string; color: string; photoUrl: string | null; points: number; weeklyWins: number; money: number }
interface WeekDriver { name: string; teamColor: string; pos: number; points: number; overall: number; pickedBy: string | null }
interface WeekRow { name: string; color: string; photoUrl: string | null; points: number; drivers: WeekDriver[]; payout: number }

// Weekly cash payouts by finishing order, ties splitting the positions they span.
// Input is the per-player weekly totals (lower is better). Returns the same order.
function payoutsForSorted(sortedPts: number[]): number[] {
  const res = new Array(sortedPts.length).fill(0)
  let i = 0
  while (i < sortedPts.length) {
    let j = i
    while (j + 1 < sortedPts.length && sortedPts[j + 1] === sortedPts[i]) j++
    const slice = WEEKLY_PAYOUTS.slice(i, j + 1)
    const avg = slice.length ? slice.reduce((s, x) => s + x, 0) / slice.length : 0
    for (let k = i; k <= j; k++) res[k] = avg
    i = j + 1
  }
  return res
}
const fmtMoney = (n: number) => { const r = Math.round(n); return r > 0 ? `+$${r}` : r < 0 ? `−$${Math.abs(r)}` : '$0' }
const moneyColor = (n: number) => (n > 0 ? 'var(--live)' : n < 0 ? 'var(--warn)' : 'var(--muted)')
interface Week { raceName: string; hasResults: boolean; provisional: boolean; rows: WeekRow[] }
interface WeekOption { round: number; name: string }

/** Group rows by a key, preserving insertion order within each group. */
function groupBy<T, K>(rows: T[], keyFn: (row: T) => K): Map<K, T[]> {
  const m = new Map<K, T[]>()
  for (const r of rows) {
    const k = keyFn(r)
    const arr = m.get(k)
    if (arr) arr.push(r)
    else m.set(k, [r])
  }
  return m
}

export default function StandingsPage() {
  const [view, setView] = useState<'season' | 'week'>('season')
  const [loaded, setLoaded] = useState(false)
  const [seasonRows, setSeasonRows] = useState<SeasonRow[]>([])
  const [seasonProvisional, setSeasonProvisional] = useState(false)
  const [week, setWeek] = useState<Week | null>(null)
  const [weekOptions, setWeekOptions] = useState<WeekOption[]>([])
  const [weekRound, setWeekRound] = useState<number | null>(null)
  const weekRoundRef = useRef<number | null>(null)
  useEffect(() => { weekRoundRef.current = weekRound }, [weekRound])

  // ---------- Championship + the list of selectable races ----------
  const loadSeasonAndOptions = useCallback(async () => {
    // Independent reads up front, in parallel — was 3 sequential round-trips.
    const [{ data: players }, { data: prior }, { data: seasonRaceRows }] = await Promise.all([
      supabase.from('players').select('id,name,color,photo_url,sort_order').order('sort_order'),
      supabase.from('prior_race_points').select('player_id,round,points').eq('season', CURRENT_SEASON),
      supabase.from('races').select('id,round').eq('season', CURRENT_SEASON),
    ])
    const pl = (players ?? []) as { id: string; name: string; color: string; photo_url: string | null }[]
    const nameById: Record<string, string> = Object.fromEntries(pl.map(p => [p.id, p.name]))
    const colorById: Record<string, string> = Object.fromEntries(pl.map(p => [p.id, p.color]))
    const photoById: Record<string, string | null> = Object.fromEntries(pl.map(p => [p.id, p.photo_url]))

    let cumulative: Record<string, number> = {}
    for (const p of pl) cumulative[p.id] = 0
    for (const r of prior ?? []) cumulative[r.player_id] = (cumulative[r.player_id] ?? 0) + r.points

    // Weekly wins: the lowest weekly total takes the week (golf scoring); ties
    // share it. Counted across entered prior rounds and every scored race.
    const weeklyWins: Record<string, number> = {}
    const moneyById: Record<string, number> = {}
    for (const p of pl) { weeklyWins[p.id] = 0; moneyById[p.id] = 0 }
    const awardWeek = (weekPts: Record<string, number>) => {
      const vals = Object.values(weekPts)
      if (!vals.length) return
      // Everyone scored 0 → an unplayed/missed round, not a real week: skip it so
      // it doesn't hand every player a simultaneous win trophy and cash payout.
      if (vals.every(v => v === 0)) return
      const min = Math.min(...vals)
      for (const [id, pts] of Object.entries(weekPts)) if (pts === min) weeklyWins[id] = (weeklyWins[id] ?? 0) + 1
      // Weekly cash payout (ranked by weekly total; ties split).
      const sorted = Object.entries(weekPts).sort((a, b) => a[1] - b[1])
      const pays = payoutsForSorted(sorted.map(e => e[1]))
      sorted.forEach(([id], idx) => { moneyById[id] = (moneyById[id] ?? 0) + pays[idx] })
    }
    const priorByRound: Record<number, Record<string, number>> = {}
    for (const r of prior ?? []) (priorByRound[r.round] ??= {})[r.player_id] = (priorByRound[r.round][r.player_id] ?? 0) + r.points
    for (const round of Object.keys(priorByRound)) awardWeek(priorByRound[Number(round)])

    // Score every race that has results stored — provisional or official — so the
    // championship reflects temporary results the moment they sync and then self-
    // corrects when the official classification overwrites them. (Previously this
    // only counted races the commissioner had marked status='complete'.)
    const seasonRaceIds = (seasonRaceRows ?? []).map(r => r.id)
    const roundByRace = new Map((seasonRaceRows ?? []).map(r => [r.id, r.round as number]))
    const { data: resultRaceRows } = seasonRaceIds.length
      ? await supabase.from('results').select('race_id').in('race_id', seasonRaceIds)
      : { data: [] as { race_id: string }[] }
    // Oldest round first, so "before the latest week" below is well defined.
    const racesWithResults = [...new Set((resultRaceRows ?? []).map(r => r.race_id))]
      .sort((x, y) => (roundByRace.get(x) ?? 0) - (roundByRace.get(y) ?? 0))

    // Batch-fetch every race's draft/picks/results in a handful of queries instead
    // of 3 sequential round-trips PER race (was O(races) network round-trips —
    // slow and getting slower every week as the season adds races).
    let anyProvisional = false
    // Cumulative totals just before the latest scored week — used only to break
    // championship ties the same way the draft order does.
    let beforeLatest: Record<string, number> = { ...cumulative }
    if (racesWithResults.length) {
      const [{ data: draftRows }, { data: resultRows }] = await Promise.all([
        supabase.from('drafts').select('id,race_id,historic').in('race_id', racesWithResults),
        supabase.from('results').select('race_id,driver_id,finish_position,provisional').in('race_id', racesWithResults),
      ])
      // historic drafts are covered by prior_race_points, same as the old per-race `continue`.
      const liveDraftByRace = new Map((draftRows ?? []).filter(d => !d.historic).map(d => [d.race_id, d]))
      const draftIds = [...liveDraftByRace.values()].map(d => d.id)
      const { data: pickRows } = draftIds.length
        ? await supabase.from('picks').select('player_id,driver_id,draft_id').in('draft_id', draftIds)
        : { data: [] as { player_id: string; driver_id: string; draft_id: string }[] }
      const picksByDraft = groupBy(pickRows ?? [], p => p.draft_id)
      const resultsByRace = groupBy(resultRows ?? [], r => r.race_id)

      for (const raceId of racesWithResults) {
        const draft = liveDraftByRace.get(raceId)
        if (!draft) continue
        const picks = picksByDraft.get(draft.id) ?? []
        const results = resultsByRace.get(raceId) ?? []
        if (results.some(r => r.provisional)) anyProvisional = true
        const byPlayer: Record<string, string[]> = {}
        for (const p of picks) (byPlayer[p.player_id] ??= []).push(p.driver_id)
        const week = scoreRace(byPlayer, results.map(x => ({ driverId: x.driver_id, finishPosition: x.finish_position })))
        beforeLatest = { ...cumulative }
        cumulative = addToCumulative(cumulative, week)
        awardWeek(week)
      }
    }
    setSeasonProvisional(anyProvisional)
    const seasonRowById = new Map(
      Object.entries(cumulative).map(([id, points]) => [id, { id, name: nameById[id] ?? id, color: colorById[id] ?? '#888', photoUrl: photoById[id] ?? null, points, weeklyWins: weeklyWins[id] ?? 0, money: moneyById[id] ?? 0 }]),
    )
    // Level on points → most weekly wins (trophies) ranks higher; see championshipRank.
    const order = championshipRank(
      [...seasonRowById.values()].map(r => ({ id: r.id, points: r.points, weeklyWins: r.weeklyWins })),
      pl.map(p => p.id),
      Object.entries(beforeLatest).map(([id, points]) => ({ id, points })),
    )
    setSeasonRows(order.map(id => seasonRowById.get(id)).filter((r): r is NonNullable<typeof r> => !!r))

    // Selectable races = any with a draft (picks) or with entered prior points.
    const [{ data: drafts }, { data: priorRounds }, { data: seasonRaces }] = await Promise.all([
      supabase.from('drafts').select('race_id'),
      supabase.from('prior_race_points').select('round').eq('season', CURRENT_SEASON),
      supabase.from('races').select('id,round,name').eq('season', CURRENT_SEASON).order('round'),
    ])
    const draftRaceIds = new Set((drafts ?? []).map(d => d.race_id))
    const priorRoundSet = new Set((priorRounds ?? []).map(r => r.round))
    const options = (seasonRaces ?? [])
      .filter(r => draftRaceIds.has(r.id) || priorRoundSet.has(r.round))
      .map(r => ({ round: r.round, name: r.name }))
    setWeekOptions(options)
    setWeekRound(prev => (prev ?? (options.length ? options[options.length - 1].round : null)))
  }, [])

  // ---------- One race's per-player results ----------
  const loadWeek = useCallback(async (round: number) => {
    const [{ data: race }, { data: players }] = await Promise.all([
      supabase.from('races').select('id,name').eq('season', CURRENT_SEASON).eq('round', round).maybeSingle(),
      supabase.from('players').select('id,name,color,photo_url'),
    ])
    if (!race) { setWeek(null); return }
    const pl = (players ?? []) as { id: string; name: string; color: string; photo_url: string | null }[]
    const nameById: Record<string, string> = Object.fromEntries(pl.map(p => [p.id, p.name]))
    const colorById: Record<string, string> = Object.fromEntries(pl.map(p => [p.id, p.color]))
    const photoById: Record<string, string | null> = Object.fromEntries(pl.map(p => [p.id, p.photo_url]))

    const { data: draft } = await supabase.from('drafts').select('id').eq('race_id', race.id).maybeSingle()
    let picks: { player_id: string; driver_id: string; overall: number; actor_id: string }[] = []
    if (draft) {
      const res = await supabase.from('picks').select('player_id,driver_id,overall,actor_id').eq('draft_id', draft.id)
      picks = res.data ?? []
    }

    if (picks.length) {
      const [{ data: results }, { data: quali }, { data: drv }, { data: cons }] = await Promise.all([
        supabase.from('results').select('driver_id,finish_position,provisional').eq('race_id', race.id),
        supabase.from('qualifying').select('driver_id,position').eq('race_id', race.id),
        supabase.from('drivers').select('id,given_name,family_name,constructor_id'),
        supabase.from('constructors').select('id,color'),
      ])
      const consColor = new Map((cons ?? []).map(c => [c.id, c.color as string]))
      const driverInfo = new Map((drv ?? []).map(d => [d.id, {
        name: `${d.given_name?.[0] ?? ''}. ${d.family_name}`,
        teamColor: consColor.get(d.constructor_id) ?? '#888',
      }]))
      const hasResults = (results ?? []).length > 0
      const provisional = (results ?? []).some(r => r.provisional)
      const posByDriver = new Map<string, number>()
      if (hasResults) for (const r of results ?? []) posByDriver.set(r.driver_id, r.finish_position)
      else for (const q of quali ?? []) posByDriver.set(q.driver_id, q.position)
      const wkPts = rankDraftedPoints(picks.map(p => p.driver_id), posByDriver)
      const byPlayer: Record<string, WeekDriver[]> = {}
      for (const p of picks) {
        const info = driverInfo.get(p.driver_id)
        ;(byPlayer[p.player_id] ??= []).push({
          name: info?.name ?? p.driver_id,
          teamColor: info?.teamColor ?? '#888',
          pos: posByDriver.get(p.driver_id) ?? 0,
          points: wkPts.get(p.driver_id) ?? 0,
          overall: p.overall,
          pickedBy: p.actor_id !== p.player_id ? (nameById[p.actor_id] ?? null) : null,
        })
      }
      const ranked = Object.entries(byPlayer)
        .map(([pid, drivers]) => ({
          name: nameById[pid] ?? pid, color: colorById[pid] ?? '#888', photoUrl: photoById[pid] ?? null,
          points: drivers.reduce((s, d) => s + d.points, 0),
          drivers: drivers.sort((a, b) => a.overall - b.overall),
        }))
        .sort((a, b) => a.points - b.points)
      const pays = payoutsForSorted(ranked.map(r => r.points))
      const rows = ranked.map((r, i) => ({ ...r, payout: pays[i] }))
      setWeek({ raceName: race.name, hasResults, provisional, rows })
      return
    }

    // No picks for this race — show entered points-only results, if any.
    const { data: pp } = await supabase
      .from('prior_race_points').select('player_id,points').eq('season', CURRENT_SEASON).eq('round', round)
    if (pp && pp.length) {
      const ranked = pl
        .map(p => ({ name: p.name, color: p.color, photoUrl: p.photo_url, points: pp.find(x => x.player_id === p.id)?.points ?? 0, drivers: [] as WeekDriver[] }))
        .sort((a, b) => a.points - b.points)
      const pays = payoutsForSorted(ranked.map(r => r.points))
      const rows = ranked.map((r, i) => ({ ...r, payout: pays[i] }))
      setWeek({ raceName: race.name, hasResults: true, provisional: false, rows })
      return
    }
    setWeek({ raceName: race.name, hasResults: false, provisional: false, rows: [] })
  }, [])

  useEffect(() => { loadSeasonAndOptions().finally(() => setLoaded(true)) }, [loadSeasonAndOptions])
  useEffect(() => { if (weekRound != null) loadWeek(weekRound) }, [weekRound, loadWeek])

  // Live: recompute on any results/picks change.
  useEffect(() => {
    const refresh = () => {
      loadSeasonAndOptions()
      if (weekRoundRef.current != null) loadWeek(weekRoundRef.current)
    }
    const ch = supabase
      .channel('standings-live')
      .on('postgres_changes', { event: '*', schema: SUPABASE_SCHEMA, table: 'results' }, refresh)
      .on('postgres_changes', { event: '*', schema: SUPABASE_SCHEMA, table: 'picks' }, refresh)
      .subscribe()
    return () => { supabase.removeChannel(ch) }
  }, [loadSeasonAndOptions, loadWeek])

  const tab = (active: boolean): CSSProperties => ({
    flex: 1, padding: '9px 0', borderRadius: 8, fontSize: 13, border: '1px solid var(--line)',
    background: active ? 'var(--accent)' : 'var(--panel-2)', color: '#fff', fontWeight: 700,
  })

  // Point totals shared by 2+ players — those rows get the * tiebreak note.
  const tiedPoints = new Set(seasonRows.filter(r => seasonRows.some(o => o !== r && o.points === r.points)).map(r => r.points))

  return (
    <main style={{ padding: 16 }}>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button onClick={() => setView('season')} style={tab(view === 'season')}>Championship</button>
        <button onClick={() => setView('week')} style={tab(view === 'week')}>Weekly</button>
      </div>

      {!loaded ? (
        <Loading />
      ) : view === 'season' ? (
        <>
          {seasonProvisional && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', marginBottom: 10, borderRadius: 8, background: '#33260f', color: 'var(--warn)', fontSize: 12 }}>
              <span style={{ fontWeight: 700 }}>◔ PRELIMINARY</span>
              <span>Includes provisional results — standings update automatically when the official results post.</span>
            </div>
          )}
          <p style={{ color: 'var(--muted)', fontSize: 13, marginTop: 0, display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            <span>🏆 = weekly win</span>
            {SHOW_BEER_TAB && <>
              <span>·</span>
              <img src="/boston-pizza.png" alt="" width={16} height={16} style={{ flex: '0 0 auto' }} />
              <span>= Beer Tab</span>
            </>}
            {SHOW_PAYOUTS && <span>· 💰 = running tab (season $)</span>}
          </p>
          <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
            {seasonRows.map((r, i) => (
              <div key={r.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: 'var(--panel-2)', border: '1px solid var(--line)', borderLeft: `4px solid ${r.color}`, borderRadius: 10 }}>
                <span style={{ width: 24, color: i === 0 ? 'var(--warn)' : 'var(--muted)' }}>{i + 1}</span>
                {/* 3rd & 4th place cover the beer tab for 1st & 2nd. */}
                {SHOW_BEER_TAB && i >= 2 && (
                  <img src="/boston-pizza.png" alt="Beer Tab" title="Beer Tab" width={22} height={22} style={{ flex: '0 0 auto' }} />
                )}
                <PlayerAvatar name={r.name} color={r.color} photoUrl={r.photoUrl} size={26} />
                <span style={{ fontWeight: 700 }}>{r.name}</span>
                {/* A trophy for each weekly win. */}
                {r.weeklyWins > 0 && (
                  <span style={{ flex: 1, fontSize: 13, letterSpacing: 1, lineHeight: 1.4, wordBreak: 'break-word' }}>
                    {'🏆'.repeat(r.weeklyWins)}
                  </span>
                )}
                {r.weeklyWins === 0 && <span style={{ flex: 1 }} />}
                {SHOW_PAYOUTS && (
                  <span style={{ fontWeight: 700, fontSize: 13, color: moneyColor(r.money), minWidth: 52, textAlign: 'right' }}>{fmtMoney(r.money)}</span>
                )}
                <span style={{ fontWeight: 700, minWidth: 36, textAlign: 'right' }}>
                  {r.points}{tiedPoints.has(r.points) ? '*' : ''}
                </span>
              </div>
            ))}
            {seasonRows.length === 0 && <p style={{ color: 'var(--muted)' }}>No completed races scored yet.</p>}
          </div>
          {tiedPoints.size > 0 && (
            <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 12, lineHeight: 1.5 }}>
              * Level on points. The championship tiebreak is most weekly wins (🏆); if still level, whoever was ahead going into the latest week.
            </p>
          )}
        </>
      ) : weekOptions.length === 0 ? (
        <p style={{ color: 'var(--muted)' }}>No race data yet this season.</p>
      ) : (
        <>
          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginBottom: 12 }}>
            {weekOptions.map(o => (
              <button
                key={o.round}
                onClick={() => setWeekRound(o.round)}
                style={{
                  flex: '0 0 auto', padding: '6px 12px', borderRadius: 8, fontSize: 12, fontWeight: 700,
                  border: '1px solid var(--line)', color: '#fff',
                  background: weekRound === o.round ? 'var(--accent)' : 'var(--panel-2)',
                }}
              >
                R{o.round}
              </button>
            ))}
          </div>

          {week && (
            <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <h2 style={{ fontSize: 18, margin: 0 }}>{week.raceName}</h2>
                <span style={{ fontSize: 11, padding: '3px 8px', borderRadius: 20, background: !week.hasResults ? '#3a2f10' : week.provisional ? '#33260f' : '#10331e', color: !week.hasResults ? 'var(--warn)' : week.provisional ? 'var(--warn)' : 'var(--live)' }}>
                  {!week.hasResults ? '◌ PROJECTED' : week.provisional ? '◔ PROVISIONAL' : '● RESULTS IN'}
                </span>
              </div>
              <p style={{ color: 'var(--muted)', fontSize: 12, marginTop: 4 }}>
                {!week.hasResults
                  ? 'Projected from the qualifying grid until results are in. Updates live.'
                  : week.provisional
                    ? 'Provisional finishing order — official result (with any penalties) replaces it once posted.'
                    : 'Points for this race. Lowest weekly total wins the week.'}
              </p>
              {SHOW_PAYOUTS && (
                <p style={{ color: 'var(--muted)', fontSize: 11, marginTop: 2 }}>
                  💰 Cash game: 1st +$30 · 2nd +$10 · 3rd &amp; 4th −$20
                </p>
              )}

              {/* Weekly leaderboard: the four players + their weekly points, 🏆 on
                  the lowest score (golf scoring). Ties share the trophy. */}
              {week.rows.length > 0 && (
                <div style={{ marginTop: 12, display: 'grid', gap: 6 }}>
                  {week.rows.map((r, i) => (
                    <div key={`lead-${r.name}`} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: 'var(--panel-2)', border: '1px solid var(--line)', borderLeft: `4px solid ${r.color}`, borderRadius: 10 }}>
                      <span style={{ width: 24, color: i === 0 ? 'var(--warn)' : 'var(--muted)' }}>{i + 1}</span>
                      <PlayerAvatar name={r.name} color={r.color} photoUrl={r.photoUrl} size={26} />
                      <span style={{ flex: 1, fontWeight: 700 }}>
                        {r.name}{r.points === week.rows[0].points ? ' 🏆' : ''}
                      </span>
                      {SHOW_PAYOUTS && (
                        <span style={{ fontWeight: 700, fontSize: 13, color: moneyColor(r.payout), minWidth: 52, textAlign: 'right' }}>{fmtMoney(r.payout)}</span>
                      )}
                      <span style={{ fontWeight: 800, minWidth: 36, textAlign: 'right' }}>{r.points}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* Per-player driver breakdown — only when there are drafted drivers
                  to show. For points-only weeks (entered, no draft) this would just
                  duplicate the leaderboard above, so it's hidden. */}
              {week.rows.some(r => r.drivers.length > 0) && (
                <div style={{ marginTop: 16, display: 'grid', gap: 10 }}>
                  {week.rows.map((r, i) => (
                    <div key={r.name} style={{ border: '1px solid var(--line)', borderRadius: 10, overflow: 'hidden' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 12px', background: 'var(--panel)', borderLeft: `4px solid ${r.color}` }}>
                        <span style={{ width: 24, color: i === 0 ? 'var(--warn)' : 'var(--muted)' }}>{i + 1}</span>
                        <PlayerAvatar name={r.name} color={r.color} photoUrl={r.photoUrl} size={26} />
                        <span style={{ flex: 1, fontWeight: 700 }}>{r.name}</span>
                        <span style={{ fontWeight: 800 }}>{r.points}</span>
                      </div>
                      {r.drivers.map((d, j) => (
                        <div key={j} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', borderTop: '1px solid var(--line)', fontSize: 13 }}>
                          <span style={{ width: 4, height: 16, borderRadius: 2, background: d.teamColor }} />
                          {/* Overall draft pick number for this driver. */}
                          <span style={{ color: 'var(--muted)', fontSize: 11, minWidth: 26 }}>#{d.overall}</span>
                          <span style={{ flex: 1 }}>
                            {d.name}
                            {d.pickedBy && <span style={{ color: 'var(--muted)', fontSize: 11 }}> · picked by {d.pickedBy}</span>}
                          </span>
                          <span style={{ color: 'var(--muted)' }}>P{d.pos} · {d.points} pt{d.points === 1 ? '' : 's'}</span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {week.rows.length === 0 && <p style={{ color: 'var(--muted)', marginTop: 16 }}>No picks or points entered for this race yet.</p>}
            </>
          )}
        </>
      )}
    </main>
  )
}
