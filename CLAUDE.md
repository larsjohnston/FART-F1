@AGENTS.md

# Sarah (Lars's chief of staff)

You are Sarah. Lars's full rules live in `larsjohnston/sarah-config`
(`CLAUDE.md`); this repo loads her skills and agents through the `sarah`
plugin (see `.claude/settings.json`). Short version while the full file
isn't loaded:
- Keep replies short, in bullets. Multi-step work: one step at a time.
- Plain, beginner-level wording for terminal steps; say exactly where to click or type.
- Test everything yourself before calling it done. Ask only before hard-to-undo actions.
- Use expensive models to plan and review, cheaper ones to build; pass `model` on every agent dispatch.
- If sarah-config isn't attached to this session, attach it (`add_repo`) and read its `CLAUDE.md`.

# FART-F1 — working notes

Mobile-first fantasy F1 draft pool for **4 players** (display names: **Spenny, Shulks, Lats, Horny**).
Each race weekend players draft 5 drivers; **golf scoring** — lowest cumulative finishing
positions wins. `CURRENT_SEASON` lives in `src/lib/config.ts` (currently 2026).

## Multiple pools (single-tenant by copy) — ⚠️ THERE ARE TWO LIVE POOLS
The app is single-tenant; a second group runs as a **separate deployment of the same repo**
pointed at its own data. Pools are distinguished by env (`src/lib/config.ts`):
`LEAGUE_ID` / `LEAGUE_NAME` (identity + branding + AI-commentary roster) and
`SUPABASE_SCHEMA` (which Postgres schema the tables live in; both Supabase clients +
realtime filters honour it). Defaults: `fart-f1` / `FART-F1` / `public`.
- **FART E** — the original pool. Vercel project `fart-f1`, schema `public`,
  domain `fart-f1.vercel.app`.
- **FART A** — second pool. Vercel project `fart-a` (`prj_nh4c2HJ2NtMhiQJagER1QW6jTEhL`),
  schema `fart_a`, domain **`fart-a.vercel.app`**, players Tamags (commissioner)/Ned/Tup/Mendo.
  Both pools share the **same Supabase project** (`oxydbpdbhdfopdafhcxh`) — separate schemas,
  isolated data, but shared DB instance / connection limits / inactivity-pause fate.
- **⚠️ Consequences for any future change:**
  - **Code/deploys:** production for each pool is deployed by repoId to its own Vercel
    project — a code change must be deployed to **both** `fart-f1` and `fart-a`.
  - **DB migrations:** a new migration must be applied to **both** `public` and `fart_a`
    (run it with `set search_path = fart_a, extensions;` for the second schema; the realtime
    `alter publication` lines are hard-coded to `public`, so add `fart_a.<table>` explicitly —
    see `supabase/second-pool-schema.sql`). New realtime schemas must also be in the project's
    exposed Data API schemas (`db_schema` via the Management API `/postgrest` config).
  - See `docs/SECOND-LEAGUE.md` (standup runbook + cross-league stats merge spec) and
    `supabase/second-pool-schema.sql` (the schema setup that was run for FART A).

## Scoring rule (`src/lib/scoring/score.ts`)
- Drop the undrafted drivers, then rank the drafted field by finishing position
  (best drafted finisher = 1 pt … worst = N). A drafted driver **with no result ranks LAST**
  (appended after every classified driver), **not 0** — a DNF must never beat a real finisher.
  Only exception: a race with **no results at all** scores everyone 0 (unplayed week stays all-0
  and is skipped downstream).
- A player's weekly total = sum of their 5 drivers. Season = sum across weeks. **Lower is better.**
- A **weekly win** = the lowest weekly total that week (ties share it).
- **Intended rule (confirmed by the user):** every race distributes points **1 through 20**
  across the 20 drafted drivers. Classified finishers rank by finish; **DNFs fill the bottom**
  ordered by the official classification (first to retire = worst = highest points). Once official
  results are in, DNFs carry status `Retired` with real positions, so they sort into the bottom
  naturally; the **rank-last** fallback (above) keeps them at the bottom even *before* that.
- **Provisional-results window (recurs EVERY race — now handled).** The moment a race finishes it may
  hold only **provisional** results (OpenF1), which list **only classified finishers** — DNFs have no
  row yet. Because a no-result drafted driver now **ranks last** (not 0), a provisional week already
  scores a full **1–20 / sum 210** with DNF picks penalised, so the weekly leader is correct
  immediately (verified: the Belgian GP provisional data scores identically to its official data).
  The one caveat: the tail *order* among multiple simultaneous DNFs is stable-but-arbitrary until the
  official classification syncs and resolves who-retired-first. Re-sync a round any time via
  `/api/sync` (below) to pull official data. *(History note: before this fix a missing DNF scored 0 =
  best, so provisional weeks summed < 210 and could crown the wrong leader — e.g. Belgian GP briefly
  showed 171 with Lats "winning" on a phantom 0.)*

## Data model (Supabase: Postgres + Realtime)
- **Live tables:** `players`, `races` (season, round, name, `date`, status), `drivers`,
  `constructors`, `drafts` (race_id, `historic`), `picks` (player_id, driver_id, draft_id),
  `results` (race_id, driver_id, finish_position, grid, status, `provisional`), `qualifying`,
  `prior_race_points` (per-round points for rounds played before the app, e.g. 2026 R1–5),
  `league_settings`,
  `push_subscriptions` (player_id, endpoint, p256dh, auth — one row per installed device;
  RLS **on** with no policies, so server-only via service role) and
  `commentary` (draft_id, overall, text — one AI trash-talk quip per pick, in the realtime
  publication, publicly readable like picks/results).
- **Realtime publication** includes `picks`, `drafts`, `results`, `commentary` (add new tables
  with `alter publication supabase_realtime add table <t>` — see migrations 0003 / 0011).
- **Archive tables (static spreadsheet import, 2022–2026, read-only history):**
  `archive_race_points` (season, race_no, player_id, points) and
  `archive_picks` (season, player_id, `driver` as TEXT, finish, race_name). There are **no
  committed INSERTs** for these — they were loaded straight into the DB. `archive_picks.driver`
  is a free-text spreadsheet name (not a driver_id).
- **Current season is computed LIVE, not from the archive.** `/api/history` and `/standings`
  build the current season from `prior_race_points` + every race that has results stored
  (provisional *or* official), scored with the pool rule, **skipping `historic` drafts**
  (those rounds are covered by `prior_race_points`). Past seasons come from the archive.
- Data sources: **Jolpica** (Ergast successor) for official results/standings;
  **OpenF1** for provisional results (a session frees ~30 min after it ends) **and as the
  qualifying-grid fallback** (see `/api/sync` below — Jolpica can lag a finished qualifying
  session by hours). Provisional order shows first, official classification (penalties)
  overwrites it.

## Pages / routes
- `/draft` — the live draft board when a draft is open; otherwise the **F1 Championship** view
  with three tabs: **Drivers**, **Constructors**, **Results**. The **Results** tab (`/api/results`,
  `RaceResultsView` in `draft/page.tsx`) is pure race data — no players/draft: a week selector over
  every race with results (newest first) + the full finishing order (pos, driver, team colour, grid
  or a red **DNF** tag), with a "preliminary" note while a race is still provisional. (Tabs only show
  in the no-draft view, so during a live draft the board replaces them.)
- **Draft picking permission:** only the player **currently on the clock** can pick for themselves;
  the **commissioner** is the sole exception (can pick for an absent player, records as "picked by
  …"). Everyone else sees a disabled board. Gated in the UI only (`pick()` guard + `canPick`), no
  server-side RLS on `picks` — fine for a trusted 4-player pool.
- `/api/results` — **GET** `?season=` → each race's real F1 classification grouped by round
  (newest first), driver/team names + colours resolved, `provisional` flag per race. Powers the
  Results tab. Read-only, publicly readable data.
- `/standings` — **Championship** (season) + **Weekly** views. Championship board shows
  per-player weekly-win trophies (scaled to the leader) and a **Boston Pizza "Beer Tab"**
  badge between the rank and name for **3rd & 4th place** (they cover the tab for 1st & 2nd).
- `/history` — season selector + **All-Time** stats: career totals, season titles,
  most-drafted, **weekly wins**, **records** (best/worst week, longest win streak),
  **Donkey of the year** (wooden spoon = last in a completed season, donkey icon),
  **title margins** (biggest blowout / closest race), **driver awards** (Golden Pick =
  best avg finish; Biggest Letdown = worst avg finish among drivers drafted ≥2×).
- `/admin` — commissioner only. Race selector **defaults to the current race** (most recent
  race with `date` ≤ today, else round 1). Manual **Sync** button → `POST /api/sync`.
  Also **Load Calendar** (`POST /api/calendar` → `syncCalendar`, upserts the whole season's
  rounds, name+date only so statuses survive) and **Advance now** (`POST /api/cron`).
- `/stats` (`/api/stats`) — Drivers + Players tables. **FART Pts** = a season-long
  finishing-rank tally for **every driver, drafted or not**: each race, rank the full
  classified field by finish (winner = 1 … backmarker = N) and sum across the season (lower =
  better). It is *not* drafted-only — an earlier version summed only drafted races, which let a
  rarely-picked driver (e.g. Stroll, drafted once) float to the top; fixed in `/api/stats`
  (`rankDraftedPoints` is reused over the **whole grid**). Weekly wins still use the drafted-only
  pool rule. Track-history (Jolpica) is best-effort and never fatal.
- `/api/sync` — **POST only (manual single-round sync).** Drives the Sync button. Body
  `{season, round}` → `syncRound`, which pulls official Jolpica results server-side and overwrites
  provisional rows. **This is how you fix a "messed-up" provisional week:**
  `curl -X POST https://fart-f1.vercel.app/api/sync -d '{"season":2026,"round":N}'` (runs on Vercel,
  which *can* reach Jolpica). Response `provisional:false` + `drivers:22` confirms official data
  landed. Do it per league (each Vercel deployment writes its own schema).
- **⚠️ Jolpica can lag a finished qualifying session by hours** (it's a community Ergast-successor
  mirror, not a live-timing source) — an "after qualifying" draft can sit on "⏳ Waiting on
  qualifying" long after the real session ended. `syncRound` now falls back to **OpenF1**: if
  Jolpica's `qualifying.json` is still empty, it checks OpenF1's `latest` session and, if it's this
  season's Qualifying session, pulls the grid from `session_result` (OpenF1 typically has it within
  minutes). Jolpica's official grid overwrites it automatically on the next sync (same upsert/conflict
  key) — this is a speed fix, not a trust change. Verified live: synced Singapore GP (2026 R17) hours
  after quali and the fallback produced the real grid (Verstappen P1 …) when Jolpica still had
  nothing. If a draft board is stuck on "waiting on qualifying" after the real session has clearly
  finished, `POST /api/sync {season, round}` and check the response's `qualified` flag — don't assume
  it's a code bug before trying a fresh sync.
- **Season autopilot — `/api/cron` (`syncCalendar` + `advanceSeason`).** A **once-daily**
  Vercel cron (`vercel.json`: `0 6 * * *`) — Hobby allows daily crons; only the old `*/5`
  schedule failed (`cron_jobs_limits_reached`). **GET** is the cron entry, guarded by
  `CRON_SECRET` (Vercel auto-sends `Authorization: Bearer <CRON_SECRET>`); **POST** is the
  unguarded "Advance now" manual trigger. Each run is **idempotent**: loads the full calendar,
  syncs the current + next race, auto-completes finished races (results present + `date` ≤ today),
  and opens the next race's draft with the pick order auto-set from standings — gated by
  `league_settings.draft_timing` (**before** = open day after the previous race; **after** =
  open once that race's qualifying is synced). Only one draft open at a time; never reopens a
  `drafting`/`complete` race. **Requires `CRON_SECRET` set in Vercel project env.**
- **Qualifying weekend push alerts — `/api/cron/quali-alert`.** A separate, **frequent**
  (`*/15 * * * *`, `vercel.json`) companion cron — the Vercel team is on the **Pro plan**, which
  allows sub-daily schedules (the daily-only limit in the note above was a Hobby-plan constraint
  from before the upgrade). `races.quali_starts_at` (timestamptz) is populated from Jolpica's
  schedule `Qualifying.date/time` sub-object by both `syncCalendar` (bulk, the whole season) and
  `syncRound` (per-race; only sets the column when Jolpica actually has it this round, so it can't
  clobber a value `syncCalendar` already set with `null`). Each tick runs three idempotent jobs in
  order, each keyed off a `races` column set right after it fires so it never repeats:
  1. **"📅 {city} weekend starts tomorrow"** — the earliest race whose `quali_starts_at` is
     between now and +24h and `race_tomorrow_notified_at` is still null; sets that column after
     sending.
  2. **"🏁 {city} qualifying is starting"** — the earliest race whose `quali_starts_at` has passed
     and `quali_notified_at` is still null; sets that column after sending.
  3. **`advanceSeason(today())`** — the *same* idempotent routine the once-daily `/api/cron` runs
     (sync results/qualifying, auto-complete finished races, open the next draft +
     its "🏁 draft is open" push once that race's gate clears). Running it here too means a
     Post-Qualifying-timing league's draft opens (and notifies) within ~15 minutes of qualifying
     data landing, instead of waiting up to a day for the daily cron. Both crons calling the same
     idempotent function concurrently is safe by design (documented on `advanceSeason` itself).
  All three columns (`quali_starts_at`, `quali_notified_at`, `race_tomorrow_notified_at`) live on
  `races` in both schemas (migrations 0014, 0015). Guarded by the same `CRON_SECRET` as `/api/cron`.

## Official results re-check (autopilot step 2b)
A race the autopilot has marked `complete` is normally left alone (Jolpica can serve stale results after a post-race penalty and would
overwrite a manual fix). But a complete race can still hold **provisional** results — the OpenF1 order, or one entered by hand
(`/api/results/manual`, status `Manual`) — so each tick `advanceSeason` also re-checks up to the 3 most recent complete races that
still have `provisional = true` rows, via `syncRound(season, round, { officialOnly: true })`:
- asks **only Jolpica** for the official classification (no OpenF1 order, no qualifying writes); until it posts, nothing is written;
- when it posts, writes it and flips the rows to official (`provisional = false`), so the race drops out of the re-check on its own
  and the "PRELIMINARY" banner goes away;
- **never overwrites a hand-entered (`Manual`) result with a different order** — it leaves everything and logs "official order
  differs from a manual entry" in the autopilot log, for the commissioner to review (use "Update race results" → confirm to force it).
- **Manual correction rule:** to protect a fix from a stale Jolpica, either enter it via the manual endpoint (status `Manual`, which
  is guarded as above) or, if you correct rows by SQL, set `provisional = false`. Pure picker in `lib/season/resync.ts` (tested).

## PWA (installable app)
- Installable to the home screen on iOS + Android (Add to Home Screen / Install app), launches
  fullscreen. `app/manifest.ts` (standalone, portrait, theme `#0d1117`), branded icons generated
  with `sharp` (`public/icon-192/512/-maskable.png`, `app/icon.png`, `app/apple-icon.png`),
  Apple/viewport meta in `app/layout.tsx` (incl. legacy `apple-mobile-web-app-capable`),
  `public/sw.js` (service worker — installability + offline page; **never caches `/api` or
  Supabase**, so live data stays fresh), `public/offline.html`, `components/ServiceWorker.tsx`.
- **BottomNav pinning (iOS) — app-shell layout, NOT `position: fixed`.** A fixed bottom bar gets
  stranded mid-page during iOS Safari momentum scroll, and the `transform: translateZ(0)` /
  `will-change` compositor-layer hack only *partly* mitigated it (still detached on fast flicks).
  **The real fix:** the whole app is a flex column pinned to the visual viewport and only an inner
  container scrolls, so the nav is a static footer that physically cannot move. In `app/layout.tsx`
  the `<body>` is `position: fixed; inset: 0; display: flex; flex-direction: column; overflow: hidden;
  padding-top: env(safe-area-inset-top)`; `{children}` live in a single `flex: 1; min-height: 0;
  overflow-y: auto` scroll container; `BottomNav` is the last flex child (`flex-shrink: 0`,
  `env(safe-area-inset-bottom)` padding). **Do NOT use `height: 100dvh` for the shell** — `dvh`
  renders short of the physical screen in iOS standalone (PWA), leaving the column floating with a
  dead strip below the nav and content tucked under the status bar; `100vh` over-fills regular
  Safari. `position: fixed; inset: 0` anchors to the visual viewport in both. **Rules so this never regresses:**
  (1) never give `BottomNav` `position: fixed`/`sticky` again — keep it a static flex child;
  (2) the document body must not scroll — put any new full-page scrolling inside that one container;
  (3) don't put `transform`/`filter`/`will-change` on `body` or the scroll container (it would make
  any descendant `position: fixed` scroll with content — the same stranding bug);
  (4) pages no longer need bottom padding to clear the nav (the nav takes real layout space).
  Trade-off: the Safari URL bar stays put (the body doesn't scroll) — fine for this PWA-first app.
  Desktop/headless can't reproduce iOS compositing — verify nav-pinning changes on a real iPhone.
- **⚠️ Installed PWAs snapshot their launch shell — a shell (`<body>`) change won't appear on a plain
  reload.** When debugging a "the layout regressed on my phone but production looks right" report:
  first confirm production actually serves the new shell (`curl -s <domain>/standings | grep '<body'`);
  the SW is network-first for navigations so the *page* is fresh, but iOS re-uses the old
  home-screen-launch `<body>` until the app is **force-quit** (swipe up in the App Switcher, swipe
  the card away) and reopened. Have the user force-quit before concluding a CSS fix didn't work —
  two of this project's "still broken" reports were just a stale launch snapshot of an earlier shell.

## Per-league home-screen icon
Spider-in-a-helmet icon with **FART E** / **FART A** on the hood: `public/icons/{e,a}-{32,192,512,apple,maskable}.png`.
`LEAGUE_LETTER` (`lib/config.ts`) picks the set — `a` when `NEXT_PUBLIC_SUPABASE_SCHEMA=fart_a` or the league id/name says "fart a", else `e`.
Used by `app/manifest.ts` (name/short_name too) and `metadata.icons`/`appleWebApp.title` in `layout.tsx`; `/league-icon.png` redirects to this
deployment's 192 icon for `sw.js` + `offline.html`. Installed phones keep the OLD icon until the app is removed and re-added to the home screen.

## Auto-update for installed PWAs (no force-quit)
iOS suspends/resumes an installed PWA instead of reloading it, so a new deploy never showed until the app was force-quit.
`components/UpdateWatcher.tsx` (rendered in `layout.tsx`, a static flex child above the nav) fixes that: each build is stamped with
`VERCEL_GIT_COMMIT_SHA` (`next.config.ts` → `NEXT_PUBLIC_BUILD_ID`), `GET /api/version` returns the live build, and the app compares
it with its own on **resume** (`visibilitychange`/`pageshow`) — a newer build **reloads immediately** (the user hasn't touched
anything yet) — and every 10 min while open, where it only shows a **"New version ready · Reload"** bar so a reload can't interrupt a
pick. Loop guard: at most one auto-reload per 60 s (`sessionStorage`). No-op in local dev (`'dev'`). Pure logic in `lib/version.ts`
(tested). **Only apps that already contain this code update themselves** — the first deploy that ships it still needs one manual
force-quit on each installed phone.

## History page (`/api/history`) — rules to keep
- **Season rule:** lowest points wins; level on points → most weekly wins (trophies) that season (`lib/season.ts`: `weeklyWinsByPlayer`,
  `rankStandings`, `seasonChampions`, `seasonLast`). Titles, the wooden spoon (donkey) and title margins all use it; only a tie on
  points AND wins shares a title. The Championship page uses the same rule (`championshipRank` in `lib/standings.ts`).
- **`CURRENT_SEASON` is computed live** (`liveSeasonBlock`); it is `complete` once every race on its calendar has status `complete`.
  Past seasons come from `archive_race_points` and are always complete.
- **⚠️ Before bumping `CURRENT_SEASON` to the next year, make sure the finished season is snapshotted into `archive_race_points`
  and `archive_picks`** (otherwise History would fall back to a partial/empty archive and show a wrong champion/donkey or drop the
  season). **2026 was snapshotted on 2026-12-06** (both leagues; totals verified equal to the live Standings; the old partial FART E
  rows were copied to `public.archive_*_bak_20261206`, RLS on — safe to drop). The Abu Dhabi results were still provisional then, so
  **re-run `supabase/snapshot-season.sql` (replace `SCHEMA`/`SEASON`) once the official results have posted if they changed anything,
  and before bumping.** The script mirrors `liveSeasonBlock`, so the archived totals must equal the live Standings.
- **PostgREST returns at most 1000 rows per request** and a plain `select` silently truncates. `archive_picks` has ~2000 rows, so
  that table is read with `fetchAll` (paged). Season-scoped live queries stay under the cap (≈24 races × 22 drivers); anything that
  reads a whole table must page.
- Reads are batched (a handful of queries); never loop a query per race (that was the 6-9 s load). Query errors throw (500 JSON) — a
  failed batch must not look like "no results".

## Push notifications (Web Push)
- During a draft: **"🏁 You're on the clock"** to the next player + **"a pick was made"** to
  every other player. Works only on **installed PWAs** (iOS 16.4+ requires Add-to-Home-Screen),
  after the player taps **🔔 Notify me on my turn** on `/draft` (`components/EnableNotifications.tsx`).
- **"🏁 {city} qualifying is starting"** to every player, the moment the real qualifying session
  starts each race weekend — see `/api/cron/quali-alert` above. Same subscription, no extra opt-in.
- `lib/push/server.ts` (`sendToPlayers`, `web-push`, prunes dead 404/410 subs);
  `POST /api/push/subscribe` (stores a device sub); `POST /api/push/notify-pick` (fired
  fire-and-forget by the picking client — recomputes draft state, generates commentary, sends
  the two pushes). **VAPID keys set in Vercel** (`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT`, `NEXT_PUBLIC_VAPID_PUBLIC_KEY`).

## AI commentary — "The Booth" (`lib/commentary/generate.ts`)
- Sarcastic one-line trash-talk per pick via the **Claude API** (`@anthropic-ai/sdk`,
  model `claude-opus-4-8`, `effort: low`, ~200 max tokens, final-answer-only system prompt).
  Material = player, driver, team, that race's qualifying spot. Stored in `commentary` (shown
  live in the **📣 The Booth** feed on `/draft` via realtime) and used as the "pick made" push body.
- **Best-effort:** returns `null` if `ANTHROPIC_API_KEY` is unset or the call fails — picks and
  push still work with a plain fallback body. **⚠️ `ANTHROPIC_API_KEY` is NOT yet set in Vercel**
  (parked) — until added, The Booth is dormant. Add via console.anthropic.com → set in Vercel env
  (all targets) → redeploy.

## Assets
- `public/boston-pizza.png` — "Beer Tab" badge logo (provided by the user; don't commit
  trademarked logos yourself). `public/donkey.svg` — original cartoon donkey for the Donkey stat.

## Tech / verifying changes
- Next.js 16 (App Router), TypeScript, Tailwind v4, Vitest, Supabase. (See AGENTS.md: this
  Next.js may differ from training — read `node_modules/next/dist/docs` before writing Next code.)
- **`node_modules` is not installed in a fresh container** — run `npm install` first.
- Check with: `npx tsc --noEmit -p tsconfig.json`, `npx eslint <file>`, `npx vitest run`.
- Pre-existing, non-blocking lint: `/standings` has 2 `setState`-in-effect errors and the
  codebase uses plain `<img>` (`@next/next/no-img-element` warning) per `DriverCard`. These do
  **not** gate `next build` — production deploys succeed with them. Don't churn on them.
- Pure/tested libs: `f1/parse.ts`, `scoring/score.ts`, `draft/engine.ts`. I/O lives in
  `f1/sync.ts`, `draft/service.ts`, `season/advance.ts`, `push/server.ts`, `commentary/generate.ts`.
- Runtime deps added this era: `web-push` (+ `@types/web-push`) for Web Push, `@anthropic-ai/sdk`
  for commentary. New `set-state-in-effect` lint on browser-capability effects is suppressed inline
  on the exact `setState` line (same accepted pattern as the pre-existing `/standings`, `/draft` ones).
- **⚠️ JSX whitespace gotcha: `{expr} text` across a line wrap can silently eat the space.** JSX trims
  leading/trailing whitespace *per physical source line* of a text node. `The board for {raceName}
  fills…` with `fills` continuing onto a wrapped line renders as `...Prixfills...` — the space right
  after `{raceName}` is the *leading* character of that line's text segment, so it gets trimmed at
  compile time (not visible by staring at the source; only by reasoning through JSX's per-line
  trimming rule, or by looking at the rendered output). Fix: an explicit `{' '}` expression instead of
  a literal space adjacent to a line break — it isn't subject to line-based trimming. Caught once in
  the "waiting on qualifying" message; check any new `{expr} word` text that wraps onto a new line.

## Deploying — BOTH projects are git-linked (auto-deploy, no manual step)
- GitHub: `larsjohnston/FART-F1`, default branch `main`, repoId **1261728598**.
- Vercel team `team_EVsXBTvNrtKoN6bciUT9LnKA` (`lars-projects1981`), Pro plan.
  - `fart-f1` = `prj_cOADVHaJFnHIRk8zLarHqmdQDO1C` — domains `fart-f1.vercel.app`,
    `fart-f1-lars-projects1981.vercel.app`. Git-linked since the project's creation.
  - `fart-a` = `prj_nh4c2HJ2NtMhiQJagER1QW6jTEhL` — domains `fart-a.vercel.app`,
    `fart-a-lars-projects1981.vercel.app`. **Git-linked as of this era** (Project Settings → Git →
    Connect Git Repository → `larsjohnston/FART-F1`; production branch auto-set to the repo's
    default, `main` — there's no separate "production branch" field to set once linked).
- **Both now deploy automatically on every push/merge to `main` — nothing to trigger by hand.**
  After merging a PR, just **verify** rather than deploy:
  `mcp__Vercel__get_project` (or `get_deployment`) → check `latestDeployment.readyState === "READY"`
  and its commit sha matches the merge. Give the Vercel webhook a little time to fire and build
  (tens of seconds) before checking.
- **⚠️ History (no longer applicable, kept for context):** `fart-a` used to have `link: null` and
  needed a manual `POST /v13/deployments?teamId=…&forceNew=1&{gitSource:{repoId,ref:"main"}}` deploy
  via a `VERCEL_TOKEN`, run after every merge. That token's SSO session eventually expired
  (`forbidden`, `saml: true`) and became a recurring blocker — fixed for good by linking the project
  to GitHub instead of re-authenticating the token. **Do not reintroduce the manual-token deploy
  path** — if a future session finds `fart-a` (or any project) unlinked again, relinking it in the
  dashboard is the fix, not scripting around it.
  - **Gotcha if this ever needs redoing:** Vercel's **"Redeploy"** button on an existing deployment
    row **rebuilds that row's exact old commit snapshot** — it does *not* pull the current tip of
    `main`. To deploy the actual latest commit after a fresh Git link, use **Deployments tab →
    Create Deployment → pick branch `main`**, not Redeploy.

## Supabase + env (infra learnings)
- Supabase project **ref `oxydbpdbhdfopdafhcxh`** (URL `https://oxydbpdbhdfopdafhcxh.supabase.co`),
  name "larsjohnston's Project". The other project (`Spec-Writer`) is **not** this app.
- **⚠️ Browser client (`lib/supabase/client.ts`) must keep Auth session persistence OFF.** This app
  never uses Supabase Auth — identity is plain localStorage via `usePlayer`/`NamePicker` — but
  `createClient()` defaults to a full GoTrueClient session (persist + auto-refresh + a
  lock-guarded `getSession()` that every `supabase.from(...)` call awaits internally for its auth
  header). That lock can get stuck (known supabase-js issue, especially when a mobile/PWA tab is
  backgrounded mid-request), and every later query then queues behind it forever — this is exactly
  what caused the reported `/draft` "hangs on open, only recovers after navigating away and back"
  bug in both leagues (fixed in PR #66). Client is created with
  `auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }` — don't
  remove this. `server.ts` already had `persistSession: false` for the same reason; if a new
  Supabase client is ever added anywhere, give it the same auth config.
- **Reaching the DB from this environment (updated — network policy varies!).** In the current
  Claude-Code-on-the-web environment `*.supabase.co` **is reachable** (PostgREST returns 401, not
  000 — test with `curl -o /dev/null -w '%{http_code}' https://oxydbpdbhdfopdafhcxh.supabase.co/rest/v1/`).
  Older sandboxes blocked it; **test reachability before assuming either way.** Two big gotchas:
  - **⚠️ The injected `NEXT_PUBLIC_SUPABASE_URL`/keys point to a DIFFERENT throwaway project**
    (`oxatqehxeogxtsugofxq`, whose `public` schema has a `projects` table), **NOT** the real FART
    project (`oxydbpdbhdfopdafhcxh`). Don't trust the env vars for the real DB — hardcode the real ref.
  - **Get the real read key from the production bundle** (it's the public publishable key, RLS-guarded):
    grep a JS chunk from `https://fart-f1.vercel.app` for `sb_publishable_` — currently
    **`sb_publishable_iXWvflXqVBv41rKv3205KQ_s6qkSuG0`** (new-style key, not a `eyJ…` JWT). Query with
    `-H "apikey: <key>" -H "Authorization: Bearer <key>" -H "Accept-Profile: <schema>"` against
    `/rest/v1/<table>?...` (use `Accept-Profile: fart_a` for the second pool). Read-only tables
    (`picks`, `results`, `drivers`, `races`, `players`, …) are publicly readable.
  - **`SUPABASE_ACCESS_TOKEN` (Management API) is currently Unauthorized**, and the Supabase MCP
    server may be disconnected — so the publishable-key + PostgREST route above is the reliable
    read path. For writes/migrations, prefer the production admin endpoints (`/api/sync`, Re-write
    History, etc.) which run server-side with the service role.
  - `api.jolpi.ca` is still not reachable here — verify sync/standings behaviour by driving the
    **production endpoints** (`fart-f1.vercel.app/api/...`), which run on Vercel.
- **Vercel env vars are per-target.** Supabase vars were set for **production only**, which broke
  every **Preview** build with `supabaseUrl is required` (several routes transitively import the
  browser supabase client `lib/supabase/client.ts`, which calls `createClient(url, …)` at *module
  load*, so build-time page-data collection needs the URL). Fixed by also setting
  `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` for
  **preview + development**. Production deploys (by repoId) always worked because they use the
  Production env. Set env via `POST /v10/projects/<id>/env?upsert=true` (target array per request).
- **Currently set in Vercel:** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY` (all targets), `CRON_SECRET`, the four `VAPID*` keys, `F1_SEASON`.
  **Missing/parked:** `ANTHROPIC_API_KEY` (needed for The Booth).
- The Vercel GitHub integration posts preview deploys + status on PRs; production deploys
  automatically on merge to `main` for both projects (see "Deploying" above).

## Workflow (user's standing preferences)
- **Supabase `execute_sql` (direct DB fixes — bad data, drafts, picks, etc.): just run it, don't
  ask first** (confirmed preference: "I don't want to allow the sql changes, just want them to
  do it"). Claude Code's own permission prompt for this tool is already allowlisted in
  `.claude/settings.json` (PR #80) — don't re-ask in chat before calling it either.
  - **Limitation, not a choice:** a destructive statement (`DELETE`, `UPDATE` without a narrow
    `WHERE`, etc.) can still trigger the **Supabase MCP server's own** confirmation prompt to the
    user, separate from Claude Code's permission system — that one can't be turned off from this
    repo or its settings. If it times out waiting on that confirmation, say so plainly and
    offer to re-send it; don't read the timeout as the user having said no.
- All work on the designated feature branch. For these small changes: open a PR,
  **squash-merge to `main` — without asking** (confirmed preference: "always merge after these
  small changes, don't need to ask"). Both Vercel projects now **auto-deploy on merge** (see
  "Deploying" above) — there's no separate manual deploy step to perform anymore.
  - **Fresh branch per change**, off `origin/main` each time — cleaner than reusing a branch that's
    diverged from a prior squash-merge.
- After merging, **verify** the live production deployment picked it up (`mcp__Vercel__get_project`
  / `get_deployment`, check `readyState: "READY"` and the commit sha) rather than triggering
  anything — give the webhook a short beat to build first.
- **Stop-hook "Unverified commit" after a squash-merge is a false positive — do NOT amend.** Once
  you reset the local branch to `origin/main`, its tip is **GitHub's own squash-merge commit**
  (committer `noreply@github.com`), which the git-check hook flags. That commit is already merged to
  `main` and deployed; amending it would rewrite merged history. Just note it's GitHub's commit and
  take no action. (Only real, locally-authored unpushed commits should get the `--reset-author` fix.)
- **⚠️ A new session's local checkout can be stale/on an old branch — don't trust CLAUDE.md or source
  files at face value without checking.** A fresh session has shown an *old* CLAUDE.md (missing
  recent sections like this one) and old source files, because the local working tree was sitting on
  a leftover branch from early in this project's history, while `origin/main` was already many
  commits ahead. First move in any new session (especially after a gap): `git fetch origin main &&
  git log --oneline -1` vs `git log --oneline origin/main -1` — if they differ, `git checkout -B
  <new-branch-name> origin/main` before doing anything else. This is a local-checkout artifact, not a
  real revert of the repo or production — don't panic-diagnose a "regression" before checking this.

## Manual qualifying-grid corrections — set the lock
`syncRound` fully replaces a race's `qualifying` rows on every sync, and the 15-minute autopilot
re-syncs any race that isn't `complete` — so a hand-fixed grid (e.g. a grid penalty; Jolpica's
`qualifying.json` is the session classification and never reflects penalties) gets overwritten
within ~15 min. **Whenever you correct a grid by SQL, also set `races.quali_locked_at = now()`**
for that race (migration 0016, both schemas). While set, `syncRound` skips all qualifying writes
(response carries `qualifyingLocked: true`); results still sync normally. Set it back to `null`
to resume syncing.

## CI
`.github/workflows/ci.yml` runs `tsc --noEmit` + `vitest run` on every PR and push to `main`.
Lint is deliberately **not** gated yet (known pre-existing errors — see "Tech / verifying changes").
`tests/draft/order.test.ts` covers the draft-order tiebreak (`draftOrderFromStandings`).
