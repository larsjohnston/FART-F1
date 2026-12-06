'use client'
import { useEffect, useState } from 'react'
import { LEAGUE_SHORT_NAME } from '@/lib/config'

// One-time notice: the home-screen icon changed, but phones keep the old one until
// the app is removed and added again. Shown once per device, dismissed for good.
// Bump the key to show a future notice again. Static flex child (never position:fixed).
const KEY = 'fart-new-icon-v1'

export default function IconNotice() {
  const [show, setShow] = useState(false)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (!localStorage.getItem(KEY)) setShow(true)
    } catch { /* private mode — just don't show it */ }
  }, [])

  function dismiss() {
    try { localStorage.setItem(KEY, '1') } catch { /* ignore */ }
    setShow(false)
  }

  if (!show) return null
  return (
    <div
      role="status"
      style={{
        flexShrink: 0, padding: '10px 16px', background: 'var(--panel-2)', borderBottom: '1px solid var(--line)',
        fontSize: 13, color: 'var(--muted)', lineHeight: 1.45,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <span><strong style={{ color: 'var(--text)' }}>New {LEAGUE_SHORT_NAME} logo!</strong> To see it on your Home Screen, re-add the app.</span>
        <span style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          <button onClick={() => setOpen(o => !o)} style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--line)', background: 'transparent', color: 'inherit', fontWeight: 600, fontSize: 13 }}>
            {open ? 'Hide' : 'How?'}
          </button>
          <button onClick={dismiss} style={{ padding: '6px 12px', borderRadius: 8, border: 0, background: 'var(--accent)', color: '#fff', fontWeight: 700, fontSize: 13 }}>
            Got it
          </button>
        </span>
      </div>
      {open && (
        <div style={{ marginTop: 8 }}>
          <div><strong>iPhone:</strong> press and hold the old icon → Remove App → Delete App. Open the site in Safari → tap Share → Add to Home Screen.</div>
          <div style={{ marginTop: 4 }}><strong>Android:</strong> press and hold the old icon → Uninstall. Open the site in Chrome → ⋮ menu → Install app.</div>
        </div>
      )}
    </div>
  )
}
