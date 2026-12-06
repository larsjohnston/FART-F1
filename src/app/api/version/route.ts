import { NextResponse } from 'next/server'
import { BUILD_ID } from '@/lib/version'

// The build this deployment is running. The app compares it with the build id
// baked into the page it loaded, to notice a new deploy while an installed PWA
// is still open (iOS resumes a suspended app without reloading it).
export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json({ id: BUILD_ID }, { headers: { 'Cache-Control': 'no-store' } })
}
