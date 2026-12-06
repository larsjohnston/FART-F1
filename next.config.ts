import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Stamp each build with its git commit so an open installed PWA can tell when a
  // newer deploy is live (see components/UpdateWatcher.tsx, /api/version).
  env: { NEXT_PUBLIC_BUILD_ID: process.env.VERCEL_GIT_COMMIT_SHA ?? 'dev' },
};

export default nextConfig;
