-- Snapshot a finished season's LIVE results into the archive tables, so History keeps
-- showing it correctly once CURRENT_SEASON moves on (a non-current season is read from
-- archive_race_points / archive_picks). Repeatable: it replaces that season's archive rows.
--
-- HOW TO USE: replace every  SCHEMA  with the pool's Postgres schema (`public` for FART E,
-- `fart_a` for FART A) and every  SEASON  with the year (e.g. 2026), then run it against the
-- project's database. Run it AFTER the final race's official results have posted (re-run it if
-- they change anything), and BEFORE changing CURRENT_SEASON in src/lib/config.ts.
-- It mirrors liveSeasonBlock in src/app/api/history/route.ts: entered prior-race points plus every
-- non-historic race with results scored by the pool rule (best drafted finisher = 1 ... worst = N),
-- keyed by race ROUND. Verify afterwards: per-player totals must equal the live Standings page.
--
-- Optional safety copy first (turn RLS on so the copy is not readable through the public API):
--   create table SCHEMA.archive_race_points_bak as select * from SCHEMA.archive_race_points where season = SEASON;
--   create table SCHEMA.archive_picks_bak       as select * from SCHEMA.archive_picks       where season = SEASON;
--   alter table SCHEMA.archive_race_points_bak enable row level security;
--   alter table SCHEMA.archive_picks_bak       enable row level security;

delete from SCHEMA.archive_race_points where season = SEASON;
delete from SCHEMA.archive_picks where season = SEASON;

insert into SCHEMA.archive_race_points (season, race_no, player_id, points)
with prior as (select round race_no, player_id, sum(points)::int pts from SCHEMA.prior_race_points where season = SEASON group by 1,2),
races_s as (select id, round from SCHEMA.races where season = SEASON),
draftlive as (select d.id draft_id, r.id race_id, r.round from SCHEMA.drafts d join races_s r on r.id = d.race_id
              where not coalesce(d.historic, false) and exists (select 1 from SCHEMA.results x where x.race_id = r.id)),
pk as (select dl.round, dl.race_id, p.player_id, p.driver_id from SCHEMA.picks p join draftlive dl on dl.draft_id = p.draft_id),
dd as (select distinct round, race_id, driver_id from pk),
ranked as (select dd.round, dd.driver_id, row_number() over (partition by dd.round order by (x.finish_position is null), x.finish_position, dd.driver_id)::int pts
           from dd left join SCHEMA.results x on x.race_id = dd.race_id and x.driver_id = dd.driver_id),
live as (select pk.round race_no, pk.player_id, sum(ranked.pts)::int pts from pk join ranked on ranked.round = pk.round and ranked.driver_id = pk.driver_id group by 1,2)
select SEASON, race_no, player_id, sum(pts)::int from (select * from prior union all select * from live) u group by race_no, player_id;

-- Every pick of the season (including backfilled/historic drafts) with its finishing position.
insert into SCHEMA.archive_picks (season, player_id, driver, finish, race_name)
select SEASON, p.player_id, trim(coalesce(dr.given_name,'') || ' ' || coalesce(dr.family_name,'')), x.finish_position, r.name
from SCHEMA.picks p join SCHEMA.drafts d on d.id = p.draft_id join SCHEMA.races r on r.id = d.race_id and r.season = SEASON
join SCHEMA.drivers dr on dr.id = p.driver_id
join SCHEMA.results x on x.race_id = r.id and x.driver_id = p.driver_id;
