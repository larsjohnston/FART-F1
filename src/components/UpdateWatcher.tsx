'use client'
import { useEffect, useState } from 'react'
import { BUILD_ID, isStale, canAutoReload } from '@/lib/version'

const CHECK_EVERY_MS = 10 * 60 * 1000
const RELOADED_KEY = 'fart-update-reloaded-at'

function lastReload(): number | null {
  try {
    const v = sessionStorage.getItem(RELOADED_KEY)
    return v ? Number(v) : null
  } catch {
    return null
  }
}

// Installed PWAs on iOS are suspended and resumed, not reloaded, so a new deploy
// never shows until the app is force-quit. This asks the server which build is
// live whenever the app comes back to the foreground (and every 10 minutes while
// it's open). On resume it reloads straight away, since the user hasn't touched
// anything yet. While the app is in use it only shows a bar, so a reload can
// never interrupt a pick mid-draft. Renders nothing when the build is current.
export default function UpdateWatcher() {
  const [stale, setStale] = useState(false)

  useEffect(() => {
    if (BUILD_ID === 'dev') return
    let busy = false

    async function check(reloadNow: boolean) {
      if (busy) return
      busy = true
      try {
        const res = await fetch('/api/version', { cache: 'no-store' })
        if (!res.ok) return
        const { id } = (await res.json()) as { id?: string }
        if (!isStale(BUILD_ID, id)) return
        if (reloadNow && canAutoReload(lastReload(), Date.now())) {
          try { sessionStorage.setItem(RELOADED_KEY, String(Date.now())) } catch { /* private mode */ }
          window.location.reload()
        } else {
          setStale(true)
        }
      } catch {
        /* offline or server busy — try again at the next resume/interval */
      } finally {
        busy = false
      }
    }

    const onVisible = () => { if (document.visibilityState === 'visible') void check(true) }
    const onPageShow = (e: PageTransitionEvent) => { if (e.persisted) void check(true) }
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void check(false)
    }, CHECK_EVERY_MS)

    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  if (!stale) return null
  // Static flex child above the nav — never position:fixed (see CLAUDE.md "BottomNav pinning").
  return (
    <div
      role="status"
      style={{
        flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12,
        padding: '8px 16px', background: 'var(--panel-2)', borderTop: '1px solid var(--line)',
        fontSize: 13, color: 'var(--muted)',
      }}
    >
      <span>New version ready</span>
      <button
        onClick={() => window.location.reload()}
        style={{ padding: '6px 12px', borderRadius: 8, border: 0, background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 13 }}
      >
        Reload
      </button>
    </div>
  )
}
