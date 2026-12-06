import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    // Tests talk to the Neon dev branch over the network.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    // Test files share one database; run them one after another.
    fileParallelism: false,
  },
})
