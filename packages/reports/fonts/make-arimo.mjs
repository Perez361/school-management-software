// Makes src/arimo.ts: the Arimo font cut down to Latin letters, for the names
// the PDFs' built-in font can't print. Only needed to change which letters it
// has. Its tools are not part of this project; in an empty folder elsewhere:
//
//   npm install subset-font @expo-google-fonts/arimo@0.4.3
//   node <this file> <that folder>
//
// Arimo is under the SIL Open Font License (OFL.txt), which allows this.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const tools = path.resolve(process.argv[2])
const subsetFont = createRequire(path.join(tools, 'x.js'))('subset-font')
const arimo = path.join(tools, 'node_modules', '@expo-google-fonts', 'arimo')
const here = path.dirname(fileURLToPath(import.meta.url))

// Everything the built-in font has (a line is printed in one font), then the
// letters of Ghana's and its neighbours' languages, their accents, and ₵.
const RANGES = [
  [0x20, 0x7e], [0xa0, 0xff], [0x100, 0x24f], [0x250, 0x2af], [0x2b0, 0x2ff], [0x300, 0x36f], [0x1e00, 0x1eff],
  [0x2010, 0x2027], [0x2030, 0x2030], [0x2039, 0x203a], [0x20ac, 0x20ac], [0x20b5, 0x20b5], [0x2122, 0x2122],
]
const letters = RANGES.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, i) => String.fromCodePoint(from + i))).join('')

const fonts = []
for (const [style, file] of [['normal', '400Regular/Arimo_400Regular.ttf'], ['bold', '700Bold/Arimo_700Bold.ttf'], ['italic', '400Regular_Italic/Arimo_400Regular_Italic.ttf']]) {
  const cut = await subsetFont(readFileSync(path.join(arimo, file)), letters, {
    targetFormat: 'truetype',
    preserveNameIds: [0, 13, 14], // the copyright and licence stay in the font
  })
  console.log(style, `${Math.round(cut.length / 1024)} KB`)
  fonts.push(`  ${style}: '${cut.toString('base64')}',`)
}
writeFileSync(path.join(here, '..', 'src', 'arimo.ts'), `// Made by fonts/make-arimo.mjs: don't edit. Arimo, Copyright The Arimo Project
// Authors, under the SIL Open Font License (fonts/OFL.txt), cut down to Latin letters.
/** The font files in base64, as jsPDF takes them. */
export const ARIMO = {
${fonts.join('\n')}
} as const
`)
copyFileSync(path.join(arimo, 'LICENSE_FONT'), path.join(here, 'OFL.txt'))
