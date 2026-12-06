import type { NextConfig } from 'next'
import path from 'path'

const isDev    = process.env.NODE_ENV === 'development'
const isDemo   = process.env.NEXT_PUBLIC_DEMO_MODE === 'true'

const nextConfig: NextConfig = {
  // `output: 'export'` is needed when the Rust binary embeds the static files.
  // Skip it in dev (rewrites must work) and for Vercel demo deployments (static
  // export strips API routes and disables dynamic routing features we rely on).
  output: isDev || isDemo ? undefined : 'export',
  trailingSlash: true,
  // Workspace packages ship TypeScript source, so Next must compile them.
  transpilePackages: ['@sms/shared'],
  // Monorepo root, set explicitly so a stray lockfile in a parent folder
  // can't make Next pick the wrong root.
  turbopack: {
    root: path.join(__dirname, '..', '..'),
  },
  images: {
    unoptimized: true,
  },
  ...(isDev
    ? {
        async rewrites() {
          return [
            {
              source: '/api/:path*',
              destination: 'http://localhost:7770/api/:path*',
            },
          ]
        },
      }
    : {}),
}

export default nextConfig
