import type { MetadataRoute } from 'next'
import { LEAGUE_SHORT_NAME, leagueIcon } from '@/lib/config'

// Web App Manifest — makes FART-F1 installable to the home screen on iOS and
// Android and launch fullscreen (no browser chrome). Colors match the app theme
// in globals.css.
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${LEAGUE_SHORT_NAME} — Fantasy F1 Pool`,
    short_name: LEAGUE_SHORT_NAME,
    description: 'Mobile-first fantasy F1 draft pool — draft 5 drivers each race, lowest score wins.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#0d1117',
    theme_color: '#0d1117',
    categories: ['sports', 'games'],
    icons: [
      { src: leagueIcon('192'), sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: leagueIcon('512'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: leagueIcon('maskable'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
