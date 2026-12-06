// Which finished races the autopilot should keep re-checking for official results.
// Pure — no I/O.

export interface RaceLite { id: string; round: number; status: string }

/** Complete races that still hold provisional results, newest first, capped at
 *  `max` (a stale old race shouldn't be polled forever). Returned in round order. */
export function pickResyncRaces<T extends RaceLite>(
  races: T[],
  provisionalRaceIds: Set<string>,
  max = 3,
): T[] {
  return races
    .filter((r) => r.status === 'complete' && provisionalRaceIds.has(r.id))
    .sort((a, b) => b.round - a.round)
    .slice(0, max)
    .sort((a, b) => a.round - b.round)
}
