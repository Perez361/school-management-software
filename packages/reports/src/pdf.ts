// Every PDF starts here, on the desktop and on the server.
import { jsPDF } from 'jspdf'
import { ARIMO } from '@sms/reports/arimo'

// What the built-in PDF fonts can print: Western European letters and common
// punctuation (WinAnsi). They have no ɔ, ɛ or ₵: "Ɔfɔri" came out as "†fTri".
const BEYOND_BUILT_IN = /[^\t\n\r\x20-\x7e\xa0-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/u

type Style = keyof typeof ARIMO
interface Font { fontName: string; fontStyle: string; metadata: { characterToGlyph(code: number): number | undefined } }

/**
 * A new A4 document. Write on it as on any other, tables included: a piece of
 * text with letters the built-in font lacks is printed in Arimo, which is drawn
 * to the same measurements. The font is only put in a PDF that needs it.
 */
export function newPdf(): jsPDF {
  const doc = new jsPDF()
  const font = () => doc.getFont() as unknown as Font
  const added = new Set<Style>()

  function useArimo(): Font {
    const { fontStyle } = font()
    const style: Style = fontStyle.startsWith('bold') ? 'bold' : fontStyle === 'italic' ? 'italic' : 'normal'
    if (!added.has(style)) {
      doc.addFileToVFS(`Arimo-${style}.ttf`, ARIMO[style])
      doc.addFont(`Arimo-${style}.ttf`, 'Arimo', style)
      added.add(style)
    }
    doc.setFont('Arimo', style)
    return font()
  }

  /** Does something with `text` in the font that has its letters, then puts the font back. */
  function inItsFont<T, R>(text: T, then: (text: T) => R): R {
    const lines = [text].flat().map((line) => (typeof line === 'string' ? line.normalize('NFC') : line))
    if (font().fontName === 'Arimo' || !lines.some((line) => typeof line === 'string' && BEYOND_BUILT_IN.test(line))) return then(text)
    const before = font()
    const arimo = useArimo()
    // Arimo has every Latin letter; what it lacks (王, an emoji) is a question mark, not another letter.
    const has = (c: string) => /[\t\n\r]/.test(c) || !!arimo.metadata.characterToGlyph(c.codePointAt(0)!)
    const known = lines.map((line) => (typeof line === 'string' ? Array.from(line, (c) => (has(c) ? c : '?')).join('') : line))
    try { return then((Array.isArray(text) ? known : known[0]) as T) } finally { doc.setFont(before.fontName, before.fontStyle) }
  }

  const write = doc.text.bind(doc)
  doc.text = (text, ...where) => inItsFont(text, (known) => write(known, ...where))
  const measure = doc.getStringUnitWidth.bind(doc)
  doc.getStringUnitWidth = (text, options) => inItsFont(text, (known) => measure(known, options))
  return doc
}
