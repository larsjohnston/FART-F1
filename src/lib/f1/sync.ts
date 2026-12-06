import { serverClient } from '@/lib/supabase/server'
import {
  parseQualifying,
  parseResults,
  parseDriversFromResults,
  parseOpenF1,
  openF1NumberToId,
  parseOpenF1Results,
  parseOpenF1Qualifying,
} from './parse'
import { TEAM_COLORS } from './teamColors'

const JOLPICA = 'https://api.jolpi.ca/ergast/f1'
const OPENF1 = 'https://api.openf1.org/v1'

async function getJSON(url: string) {
  const res = await fetch(url, {
    cache: 'no-store',
    headers: { Accept: 'application/json', 'User-Agent': 'fart-f1-pool/1.0' },
  })
  if (!res.ok) {
    // Keep a snippet of the reply so a refusal (403 / rate limit / block page) is
    // diagnosable from the commissioner screen instead of a bare status code.
    const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160)
    throw new Error(`fetch ${url} -> ${res.status}${body ? ` (${body})` : ''}`)
  }
  return res.json()
}

/** Jolpica's schedule entries carry a `Qualifying: {date, time}` sub-object once
 *  that session is on the published calendar (`time` is already UTC, e.g.
 *  "13:30:00Z") — combine into one ISO timestamp for the quali-alert cron. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function qualiStartISO(raceMeta: any): string | null {
  const date = raceMeta?.Qualifying?.date
  if (!date) return null
  return `${date}T${raceMeta.Qualifying.time ?? '00:00:00Z'}`
}

/** Sync one race round: drivers, constructors, qualifying, and results (if available). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchQualifying(season: number, round: number): Promise<any> {
  try {
    const qj = await getJSON(`${JOLPICA}/${season}/${round}/qualifying.json`)
    return qj?.MRData?.RaceTable?.Races?.[0]?.QualifyingResults?.length ? qj : null
  } catch {
    return null // not qualified yet
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchResults(season: number, round: number): Promise<any> {
  try {
    const rj = await getJSON(`${JOLPICA}/${season}/${round}/results.json`)
    return rj?.MRData?.RaceTable?.Races?.[0]?.Results?.length ? rj : null
  } catch {
    return null // not raced yet
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchOpenF1Drivers(): Promise<any[]> {
  try {
    return await getJSON(`${OPENF1}/drivers?session_key=latest`)
  } catch {
    return [] // headshots/colors unavailable this run
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function fetchOpenF1Sessions(): Promise<any> {
  try {
    return await getJSON(`${OPENF1}/sessions?session_key=latest`)
  } catch {
    return null // provisional feed unavailable this run
  }
}

/** Options for a sync run. `officialOnly` is for re-checking a race that is already
 *  complete but still holds provisional results: it asks ONLY Jolpica for the official
 *  classification, never writes the OpenF1 provisional order, never touches qualifying,
 *  and — if the official order differs from a result the commissioner entered by hand
 *  (status 'Manual') — leaves everything as is, so a stale Jolpica can't undo a manual
 *  correction. Returns early (no writes) while Jolpica has no official results yet. */
export interface SyncOptions { officialOnly?: boolean }

export async function syncRound(season: number, round: number, opts: SyncOptions = {}) {
  const officialOnly = !!opts.officialOnly
  const db = serverClient()

  // These five upstream fetches are all independent of each other (none needs
  // another's result — the OpenF1 "sessions" match below only needs raceMeta,
  // which is cheap and synchronous once schedJson resolves), so running them
  // in parallel instead of one after another cuts a multi-second sequential
  // chain down to roughly the slowest single call. Each keeps its own
  // try/catch and empty/null fallback exactly as before.
  // The schedule fetch must not take the whole sync down with it: if Jolpica
  // refuses or is unreachable (seen live: HTTP 403 on race day), keep the error
  // and fall back to the race row we already have, so the OpenF1 provisional
  // results / qualifying paths below still run.
  const fetchSchedule = async () => {
    try {
      return { json: await getJSON(`${JOLPICA}/${season}/${round}.json`), error: null as unknown }
    } catch (e) {
      return { json: null, error: e }
    }
  }
  const [sched, qualiJson, resultsJson, openf1Raw, sessions] = await Promise.all([
    fetchSchedule(),
    officialOnly ? Promise.resolve(null) : fetchQualifying(season, round),
    fetchResults(season, round),
    officialOnly ? Promise.resolve([]) : fetchOpenF1Drivers(),
    officialOnly ? Promise.resolve(null) : fetchOpenF1Sessions(),
  ])
  // Official-only re-check and Jolpica has nothing yet: nothing to do, no writes.
  if (officialOnly && !resultsJson) {
    return { officialOnly: true, official: false, wrote: false, reason: 'official results not posted yet' }
  }

  // Race meta comes from the SCHEDULE endpoint — it exists as soon as the season
  // calendar is published, so a round that hasn't qualified yet still resolves
  // (instead of failing with a misleading "no race" error).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let raceMeta: any = sched.json?.MRData?.RaceTable?.Races?.[0]
  let scheduleFromDb = false
  if (!sched.json) {
    const { data: known } = await db
      .from('races').select('name,date').eq('season', season).eq('round', round).maybeSingle()
    if (!known?.name) throw sched.error // never seen this round and Jolpica is out: nothing to go on
    raceMeta = { raceName: known.name, date: known.date }
    scheduleFromDb = true
    console.warn(`schedule-fallback round=${round}: Jolpica schedule unavailable (${String(sched.error)}); using stored race row`)
  } else if (!raceMeta) {
    throw new Error(`Round ${round} isn’t on the ${season} F1 calendar.`)
  }

  // OpenF1 supplies driver headshots + live livery colors, but it is cosmetic
  // and locks down to paid users *during a live session* (i.e. while the race is
  // running). Never let it block the core Jolpica draft data — cards fall back to
  // colored initials, and TEAM_COLORS covers team colors.
  const openf1 = parseOpenF1(openf1Raw)

  // Driver-number -> our driverId map sourced from the DB's existing roster (not
  // just this round's Jolpica payload, which is empty exactly when we need the
  // OpenF1 qualifying fallback below — the season's grid is already known from
  // prior rounds).
  const { data: knownDrivers } = await db.from('drivers').select('id,code')
  const dbCodeToId = Object.fromEntries((knownDrivers ?? []).map((d) => [d.code, d.id]))
  const dbNumberToId = openF1NumberToId(openf1Raw, dbCodeToId)

  // OpenF1 publishes the provisional finishing order at the flag — minutes ahead
  // of Jolpica's official classification — and, just as usefully, the qualifying
  // grid the moment that session ends (Jolpica/Ergast-style mirrors can lag the
  // real qualifying session by hours). The "sessions" list was already fetched
  // above in parallel; only trust it if that session is THIS round's race or
  // qualifying (matched by date for the race, by year for qualifying — quali
  // runs a day or two before the race, so it won't share the race's date), so a
  // stale "latest" session can never bleed onto the wrong round. Tolerate any
  // failure (paid lock mid-session, outage) and fall back to the official path.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let openf1Result: any[] = []
  let openf1MatchesRound = false
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let openf1QualiResult: any[] = []
  let openf1MatchesQuali = false
  try {
    const sess = Array.isArray(sessions) ? sessions[0] : null
    const isRace = sess?.session_type === 'Race' || sess?.session_name === 'Race'
    const isQuali = sess?.session_type === 'Qualifying' || sess?.session_name === 'Qualifying'
    if (sess && isRace && sess.year === season && sess.date_start?.slice(0, 10) === raceMeta.date) {
      openf1MatchesRound = true
      openf1Result = await getJSON(`${OPENF1}/session_result?session_key=latest`)
    } else if (sess && isQuali && sess.year === season) {
      openf1MatchesQuali = true
      openf1QualiResult = await getJSON(`${OPENF1}/session_result?session_key=latest`)
    }
  } catch {
    // provisional feed unavailable this run
  }

  // Pulling results does NOT auto-score the race: preserve an in-progress
  // 'drafting' (or already 'complete') status so the commissioner can verify in
  // This Week, then explicitly Close & score. Only a brand-new round that's
  // already raced lands as 'complete'.
  const { data: existing } = await db
    .from('races').select('status').eq('season', season).eq('round', round).maybeSingle()
  const status =
    existing?.status === 'drafting' || existing?.status === 'complete'
      ? existing.status
      : resultsJson
        ? 'complete'
        : 'upcoming'

  // Upsert race row. Only include quali_starts_at when Jolpica actually has it
  // this round — omitting the key (rather than sending null) means a later
  // fetch that happens not to carry it can't clobber a value already set by an
  // earlier sync (e.g. via syncCalendar's season-wide schedule).
  const qualiISO = qualiStartISO(raceMeta)
  const { data: raceRow, error: raceErr } = await db
    .from('races')
    .upsert(
      { season, round, name: raceMeta.raceName, date: raceMeta.date, status, ...(qualiISO ? { quali_starts_at: qualiISO } : {}) },
      { onConflict: 'season,round' },
    )
    .select()
    .single()
  if (raceErr || !raceRow)
    throw new Error(`races upsert failed: ${raceErr?.message ?? 'no row'}`)
  const raceId = raceRow.id

  // Drivers + constructors come from results when raced; otherwise reshape the
  // qualifying JSON so parseDriversFromResults can pull from Driver + Constructor.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let driverPayload: any
  if (resultsJson) {
    driverPayload = resultsJson
  } else if (qualiJson) {
    driverPayload = {
      MRData: {
        RaceTable: {
          Races: [
            {
              Results: (qualiJson.MRData.RaceTable.Races[0].QualifyingResults ?? []).map(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (q: any) => ({
                  Driver: q.Driver,
                  Constructor: q.Constructor,
                  position: q.position,
                }),
              ),
            },
          ],
        },
      },
    }
  } else {
    // Round on the calendar but not yet qualified — no drivers to add this run.
    driverPayload = { MRData: { RaceTable: { Races: [{ Results: [] }] } } }
  }
  const { drivers, constructors } = parseDriversFromResults(driverPayload)

  const { error: cErr } = await db.from('constructors').upsert(
    constructors.map((c) => ({ id: c.id, name: c.name, color: TEAM_COLORS[c.id] ?? '#888' })),
    { onConflict: 'id' },
  )
  if (cErr) throw new Error(`constructors upsert failed: ${cErr.message}`)

  const { error: dErr } = await db.from('drivers').upsert(
    drivers.map((d) => ({
      id: d.id,
      code: d.code,
      number: d.number,
      given_name: d.givenName,
      family_name: d.familyName,
      constructor_id: d.constructorId,
      headshot_url: openf1[d.code]?.headshotUrl ?? null,
    })),
    { onConflict: 'id' },
  )
  if (dErr) throw new Error(`drivers upsert failed: ${dErr.message}`)

  // Enrich constructor colors from OpenF1 (any current driver on the team).
  // Independent per-constructor updates (idempotent — same value either way
  // for a given team) — run them concurrently instead of one round-trip at a
  // time, which was the single biggest contributor to a sync's wall-clock
  // time with a full 20+ driver grid.
  await Promise.all(
    drivers.map((d) => {
      const col = openf1[d.code]?.teamColour
      return col ? db.from('constructors').update({ color: col }).eq('id', d.constructorId) : null
    }),
  )

  // Qualifying rows. Jolpica is authoritative; when it hasn't posted yet, fall
  // back to OpenF1's just-finished Qualifying session so the draft board can
  // open the moment the real session ends instead of waiting on Jolpica's lag
  // (sometimes hours). The next sync overwrites these with Jolpica's official
  // grid the moment it's available (same upsert, same conflict key).
  // A classification can only ever have one driver per position — two drivers
  // sharing a position means it isn't trustworthy yet (a partial/incremental
  // post, a live OpenF1 snapshot taken mid-session, or — confirmed live for
  // round 19 — Jolpica's own mirror occasionally publishing a genuinely
  // invalid classification with a tie baked in, not just a lag/empty case).
  const uniquePositions = (rows: { position: number }[]) =>
    rows.length > 0 && new Set(rows.map((r) => r.position)).size === rows.length

  const jolpicaQ = qualiJson ? parseQualifying(qualiJson) : []
  let q = jolpicaQ
  let qualiSource = jolpicaQ.length ? 'jolpica' : null
  if (!uniquePositions(jolpicaQ) && openf1MatchesQuali && openf1QualiResult.length) {
    const openf1Q = parseOpenF1Qualifying(openf1QualiResult, dbNumberToId)
    // Don't trade a tie for a silent gap: unique positions alone isn't
    // "trustworthy" if OpenF1 simply dropped a driver Jolpica itself knows
    // about (seen live — OpenF1 can fail to resolve one driver's number and
    // just omit him, which would make him un-draftable on the board, a worse
    // failure than a duplicate since nothing flags it). Only accept OpenF1's
    // version if it covers at least as many drivers as Jolpica's own set.
    if (uniquePositions(openf1Q) && openf1Q.length >= jolpicaQ.length) {
      q = openf1Q
      qualiSource = 'openf1'
    }
  }
  // Lightweight diagnostic — one line per sync, cheap, and the only way a
  // rejection (below) is explainable from Vercel logs instead of guessed at.
  console.log(
    `quali-sync round=${round} source=${q.length ? (qualiSource ?? 'openf1') : 'none'} ` +
      `jolpicaRows=${jolpicaQ.length} openf1Rows=${openf1QualiResult.length} ` +
      `positions=${JSON.stringify(q.map((r) => ({ d: r.driverId, p: r.position })))}`,
  )
  // Writing a set with duplicate positions would corrupt the board (ties, a
  // missing slot) and, worse, upsert only touches the drivers in THIS fetch —
  // if an earlier sync wrote a fuller set (e.g. the OpenF1 fallback) and a
  // newer one only covers some drivers, upsert alone leaves the rest stale,
  // mixing old and new rows into exactly this kind of inconsistent table. So:
  // reject a set with duplicate positions outright, and otherwise fully
  // REPLACE this race's qualifying rows (delete then insert) instead of
  // merging, so a differently-sized fetch can never leave stale leftovers
  // behind.
  const hasDuplicatePositions = !uniquePositions(q)
  // Manual-correction lock: `races.quali_locked_at` (migration 0016) marks a
  // grid the commissioner corrected by hand — e.g. a grid penalty, which
  // Jolpica's qualifying.json never reflects (it's the session classification,
  // not the starting grid). The autopilot re-syncs an open race every ~15 min,
  // so without this the correction is silently replaced on the next tick
  // (confirmed live, round 21). While locked, leave the stored grid alone
  // entirely — no replace, no self-heal. Clear the column to resume syncing.
  const qualiLocked = officialOnly || !!(raceRow as { quali_locked_at?: string | null }).quali_locked_at
  if (qualiLocked) {
    console.log(`quali-sync round=${round} skipped: grid locked by manual correction`)
  } else if (q.length && !hasDuplicatePositions) {
    const { error: delErr } = await db.from('qualifying').delete().eq('race_id', raceId)
    if (delErr) throw new Error(`qualifying delete failed: ${delErr.message}`)
    const { error: qErr } = await db.from('qualifying').insert(
      q.map((r) => ({ race_id: raceId, driver_id: r.driverId, position: r.position })),
    )
    if (qErr) throw new Error(`qualifying insert failed: ${qErr.message}`)
  } else {
    // Self-heal: this fetch wasn't good enough to replace what's stored, but
    // what's stored might ALREADY be bad — either the corrupt-tie merge
    // described above, or (seen live — the earlier version of the OpenF1
    // guard below accepted a unique-but-short set) missing a driver Jolpica's
    // own roster knows about. Either way a broken board is worse than
    // "waiting on qualifying" — clear it so a later sync can bring a clean,
    // COMPLETE classification instead of silently making a driver
    // un-draftable.
    const { data: existingQ } = await db.from('qualifying').select('position').eq('race_id', raceId)
    const existingIsBad =
      !!existingQ?.length &&
      (new Set(existingQ.map((r) => r.position)).size !== existingQ.length || existingQ.length < drivers.length)
    if (existingIsBad) {
      const { error: healErr } = await db.from('qualifying').delete().eq('race_id', raceId)
      if (healErr) throw new Error(`qualifying self-heal delete failed: ${healErr.message}`)
    }
  }

  // Results rows: Jolpica's official classification is authoritative and wins
  // the moment it posts (it carries any post-race penalties). Until then, fall
  // back to OpenF1's provisional order — published at the flag — so standings
  // appear fast; the next sync overwrites it once the official result lands.
  const codeToId = Object.fromEntries(drivers.map((d) => [d.code, d.id]))
  // Also map via the stored roster: when Jolpica returned nothing this run,
  // `drivers` above is empty and the OpenF1 provisional order couldn't be matched.
  const numberToId = { ...dbNumberToId, ...openF1NumberToId(openf1Raw, codeToId) }
  const provisionalRows = openf1MatchesRound ? parseOpenF1Results(openf1Result, numberToId) : []

  let writeRows: ReturnType<typeof parseResults> | null = null
  let provisional = false
  if (resultsJson) {
    writeRows = parseResults(resultsJson) // official — penalties applied
  } else if (provisionalRows.length) {
    writeRows = provisionalRows // provisional — fast, until the official posts
    provisional = true
  }

  // Official-only: never overwrite a result the commissioner entered by hand with a
  // DIFFERENT order (Jolpica can be stale after a post-race penalty). If the official
  // order matches — or there are no manual rows — write it, which also flips the rows
  // to official (provisional=false). Otherwise leave everything and report it.
  if (officialOnly && writeRows?.length) {
    const { data: existing } = await db
      .from('results').select('driver_id,finish_position,status').eq('race_id', raceId)
    const officialPos = new Map(writeRows.map((r) => [r.driverId, r.finishPosition]))
    const manualDiffers = (existing ?? []).some(
      (e) => e.status === 'Manual' && officialPos.get(e.driver_id) !== e.finish_position,
    )
    if (manualDiffers) {
      console.warn(`official-resync round=${round}: official order differs from a manual entry — left as is`)
      return { officialOnly: true, official: true, wrote: false, reason: 'official order differs from a manual entry — review it on the Commissioner page' }
    }
  }

  if (writeRows?.length) {
    const { error: resErr } = await db.from('results').upsert(
      writeRows.map((r) => ({
        race_id: raceId,
        driver_id: r.driverId,
        finish_position: r.finishPosition,
        grid: r.grid,
        status: r.status,
        provisional,
      })),
      { onConflict: 'race_id,driver_id' },
    )
    if (resErr) throw new Error(`results upsert failed: ${resErr.message}`)
  }

  return {
    raceId,
    raced: !!writeRows?.length,
    officialOnly,
    wrote: !!writeRows?.length,
    provisional,
    qualified: q.length > 0 && !hasDuplicatePositions,
    qualifyingRejected: q.length > 0 && hasDuplicatePositions,
    qualifyingLocked: qualiLocked,
    scheduleFromDb,
    drivers: drivers.length,
  }
}

/** Load the full season calendar into `races` so every round shows up in the
 * commissioner dropdown immediately — well before any qualifying/results exist.
 * Upserts name + date + quali_starts_at (once Jolpica has it) only, so an
 * existing round's status (drafting/complete) is never clobbered; brand-new
 * rounds land with the table default 'upcoming'. */
export async function syncCalendar(season: number) {
  const db = serverClient()

  // The schedule endpoint lists the whole published calendar for the season.
  const schedJson = await getJSON(`${JOLPICA}/${season}.json`)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const races: any[] = schedJson?.MRData?.RaceTable?.Races ?? []
  if (!races.length) throw new Error(`No ${season} calendar published yet.`)

  const rows = races.map((r) => ({
    season,
    round: Number(r.round),
    name: r.raceName as string,
    date: (r.date as string) ?? null,
    quali_starts_at: qualiStartISO(r),
  }))

  const { error } = await db.from('races').upsert(rows, { onConflict: 'season,round' })
  if (error) throw new Error(`races calendar upsert failed: ${error.message}`)

  return { rounds: rows.length, names: rows.map((r) => r.name) }
}
