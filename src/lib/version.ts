// Build-version helpers for the "new version available" check. Pure — no I/O.

/** Stamped into the bundle at build time (see next.config.ts). 'dev' locally. */
export const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev'

/** True when the server is running a different build than this page was loaded
 *  from. An empty/unknown server id or a dev build never counts as stale. */
export function isStale(current: string, latest: string | null | undefined): boolean {
  if (!latest || current === 'dev' || latest === 'dev') return false
  return latest !== current
}

/** Loop guard: don't auto-reload again within `gapMs` of the last auto-reload
 *  (e.g. while a rollout is half-done and two builds are answering). */
export function canAutoReload(lastReloadAt: number | null, now: number, gapMs = 60_000): boolean {
  return lastReloadAt === null || now - lastReloadAt >= gapMs
}
