// Season ranking helpers shared by the History API. Pure — no I/O.
//
// League rule: lowest points wins; players level on points are separated by
// MOST WEEKLY WINS (trophies) that season. If still level, they share the rank.

/** Weekly wins per player over a season's races: the lowest total that week wins,
 *  ties share it, and an all-zero week (unplayed / zeroed backfill) is skipped. */
export function weeklyWinsByPlayer(
  races: { pts: Record<string, number> }[],
  playerIds: string[],
): Record<string, number> {
  const wins: Record<string, number> = {}
  for (const id of playerIds) wins[id] = 0
  for (const w of races) {
    const vals = Object.values(w.pts)
    if (!vals.length || vals.every(v => v === 0)) continue
    const min = Math.min(...vals)
    for (const [id, v] of Object.entries(w.pts)) if (v === min) wins[id] = (wins[id] ?? 0) + 1
  }
  return wins
}

/** Best-placed first: fewer points, then more weekly wins. Stable otherwise. */
export function rankStandings<T extends { id: string; points: number }>(
  rows: T[],
  wins: Record<string, number>,
): T[] {
  return [...rows].sort((a, b) => a.points - b.points || (wins[b.id] ?? 0) - (wins[a.id] ?? 0))
}

/** Ids that hold the title: whoever tops the ranked table, plus anyone level with
 *  them on BOTH points and weekly wins (a genuine shared title). */
export function seasonChampions(
  ranked: { id: string; points: number }[],
  wins: Record<string, number>,
): string[] {
  if (!ranked.length) return []
  const top = ranked[0]
  return ranked
    .filter(r => r.points === top.points && (wins[r.id] ?? 0) === (wins[top.id] ?? 0))
    .map(r => r.id)
}

/** Ids in last place of the ranked table (the wooden spoon): the bottom row, plus
 *  anyone level with it on BOTH points and weekly wins. */
export function seasonLast(
  ranked: { id: string; points: number }[],
  wins: Record<string, number>,
): string[] {
  if (!ranked.length) return []
  const last = ranked[ranked.length - 1]
  return ranked
    .filter(r => r.points === last.points && (wins[r.id] ?? 0) === (wins[last.id] ?? 0))
    .map(r => r.id)
}
