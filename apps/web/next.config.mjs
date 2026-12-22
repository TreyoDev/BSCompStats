/** @type {import('next').NextConfig} */
const nextConfig = {
  // Standalone output keeps the runtime image small: Next traces exactly the
  // files it needs instead of shipping the whole node_modules tree.
  output: 'standalone',
  // The mock tournament (scripts/mock.sh) builds into its own folder, so it can run next to the tests' dev server.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  outputFileTracingRoot: new URL('../../', import.meta.url).pathname,
  transpilePackages: ['@bscs/core', '@bscs/db', '@bscs/mod'],
  // A local preview opened from another machine (DEV_LOGIN_HOST) is another origin to the dev server.
  allowedDevOrigins: process.env.DEV_LOGIN_HOST ? [process.env.DEV_LOGIN_HOST] : [],
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: '*.beatleader.com' },
      { protocol: 'https', hostname: '*.beatleader.xyz' },
      { protocol: 'https', hostname: '*.beatsaver.com' },
      { protocol: 'https', hostname: 'cdn.discordapp.com' },
    ],
  },
  // BeatLeader's .bplist files embed a multi-megabyte cover image, and the
  // default 1 MB cap rejected them before the import's own 25 MB check ran.
  experimental: { serverActions: { bodySizeLimit: '25mb' } },
  // Pages that went away long ago, still in old messages and bookmarks.
  redirects: async () => [
    { source: '/t/:slug/stats/:playerId', destination: '/t/:slug/teams', permanent: false },
    { source: '/t/:slug/stats', destination: '/t/:slug', permanent: false },
    { source: '/account', destination: '/account/api-keys', permanent: false },
  ],
  eslint: { ignoreDuringBuilds: true },
};

export default nextConfig;
