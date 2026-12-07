// `pnpm --filter @sms/mobile start:live`: the app against the live API on
// Render instead of this computer's API (works on any OS, no env var to type).
import { spawn } from 'node:child_process'

const child = spawn('npx', ['expo', 'start', ...process.argv.slice(2)], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, EXPO_PUBLIC_API_URL: 'https://sms-api-bidh.onrender.com' },
})
child.on('exit', (code) => process.exit(code ?? 0))
