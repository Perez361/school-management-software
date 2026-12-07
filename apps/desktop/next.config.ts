import type { NextConfig } from 'next'
import path from 'path'
import { readFileSync } from 'fs'

const isDev = process.env.NODE_ENV === 'development'
const { version } = JSON.parse(readFileSync(path.join(__dirname, 'package.json'), 'utf8')) as { version: string }

// The desktop app talks to the online API. Builds for schools must point at the
// production API (Render); without it the app would try http://localhost:4000.
if (!isDev && !process.env.NEXT_PUBLIC_API_URL) {
  console.warn('\nWarning: NEXT_PUBLIC_API_URL is not set: this build will call http://localhost:4000.\n'
    + '   Set it to the Render API address before building the installer.\n')
}

const nextConfig: NextConfig = {
  // Tauri loads the UI as static files from ../out.
  output: isDev ? undefined : 'export',
  trailingSlash: true,
  // Workspace packages ship TypeScript source, so Next must compile them.
  transpilePackages: ['@sms/shared', '@sms/reports'],
  // Monorepo root, set explicitly so a stray lockfile in a parent folder
  // can't make Next pick the wrong root.
  turbopack: {
    root: path.join(__dirname, '..', '..'),
  },
  experimental: {
    // Turbopack's disk cache needs the CPU's BMI2 instructions and crashes on
    // processors without them ("CPU doesn't support the bmi2 instructions").
    turbopackFileSystemCacheForDev: false,
  },
  images: {
    unoptimized: true,
  },
  env: {
    // Sent with sign-in so admins can see which app version each computer runs.
    NEXT_PUBLIC_APP_VERSION: version,
  },
}

export default nextConfig
