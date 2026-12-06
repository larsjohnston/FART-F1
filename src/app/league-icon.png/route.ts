import { NextResponse } from 'next/server'
import { leagueIcon } from '@/lib/config'

// The service worker and offline page can't know which league they're in, so they
// ask for this stable URL and get this deployment's icon.
export function GET(req: Request) {
  return NextResponse.redirect(new URL(leagueIcon('192'), req.url), 307)
}
