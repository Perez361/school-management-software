import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // These tests talk to Neon over the network.
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
})
