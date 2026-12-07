// `pnpm release:desktop 0.2.0`: sets the desktop app's version in every place
// it lives (package.json, tauri.conf.json, Cargo.toml, Cargo.lock), so the
// installer, the updater and the version shown in Settings all agree.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const version = process.argv[2]
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) {
  console.error('Usage: pnpm release:desktop <version>, e.g. pnpm release:desktop 0.2.0')
  process.exit(1)
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const desktop = path.join(root, 'apps', 'desktop')

const edit = (file, change) => {
  const before = readFileSync(file, 'utf8')
  const after = change(before)
  if (after === before) throw new Error(`Version not found in ${path.relative(root, file)}`)
  writeFileSync(file, after)
  console.log(`  ${path.relative(root, file)}`)
}

console.log(`Desktop app version → ${version}`)
edit(path.join(desktop, 'package.json'), (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`))
edit(path.join(desktop, 'src-tauri', 'tauri.conf.json'), (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`))
edit(path.join(desktop, 'src-tauri', 'Cargo.toml'), (s) => s.replace(/(\[package\][^[]*?\nversion = ")[^"]+(")/, `$1${version}$2`))
edit(path.join(desktop, 'src-tauri', 'Cargo.lock'), (s) => s.replace(/(\[\[package\]\]\r?\nname = "app"\r?\nversion = ")[^"]+(")/, `$1${version}$2`))
console.log(`\nNext: commit, then  git tag desktop-v${version}  and  git push origin master desktop-v${version}`)
