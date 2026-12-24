// The templates run in Node (the API's background jobs) and make real PDFs.
import { describe, expect, it } from 'vitest'
import { reportCardsPdf, type ReportCardData } from '../src/report-cards'
import { feeStatementsPdf } from '../src/fee-statements'
import { headRemark, teacherRemark } from '../src/remarks'
import { newPdf } from '../src/pdf'

const card = (id: string, name: string): ReportCardData => ({
  school: { name: 'Demo Basic School', reportNextTermName: 'Term 2', reportNextTermFeeMinor: 150_000 },
  term: { name: 'Term 1', sequence: 1, academicYear: '2026/2027' },
  student: { id, studentNo: 'DEMO1-2026-0001', name, gender: 'female', className: 'JHS 1' },
  results: [
    { subject: 'Mathematics', ca: 40, exam: 80, total: 80, grade: 'A', remark: 'Excellent' },
    { subject: 'English Language', ca: 30, exam: 60, total: 60, grade: 'C', remark: null },
  ],
  average: 70, position: 3, classSize: 22,
  billing: { totalMinor: 158_000, paidMinor: 100_000, owedMinor: 58_000, overpaidMinor: 0, earlierOwedMinor: 0 },
  attendance: { totalDays: 10, present: 9, absent: 1, late: 0, excused: 0 },
})

const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
const isPdf = (bytes: Uint8Array) => text(bytes.slice(0, 5)) === '%PDF-'
/** The text on the pages: jsPDF writes each piece as "(text) Tj", with brackets escaped. */
const printed = (bytes: Uint8Array) => [...text(bytes).matchAll(/\((.*)\) Tj/g)].map((m) => m[1].replace(/\\([()\\])/g, '$1')).join('\n')
/** The pieces of text printed in the added font, which jsPDF writes as glyph numbers, read back through the PDF's own table of letters. */
function inArimo(bytes: Uint8Array): string[] {
  const pdf = text(bytes)
  const object = (id: string) => pdf.split(`\n${id} 0 obj\n`)[1].split('\nendobj')[0]
  const letters = new Map([...pdf.matchAll(/\/(F\d+) (\d+) 0 R/g)].flatMap(([, name, id]) => {
    const table = object(id).match(/\/ToUnicode (\d+) 0 R/)
    return table ? [[name, new Map([...object(table[1]).matchAll(/<(\w{4})><(\w{4})>/g)].map(([, glyph, code]) => [glyph, String.fromCharCode(parseInt(code, 16))]))] as const] : []
  }))
  return [...pdf.matchAll(/\/(F\d+) [\d.]+ Tf[^<(]*?<([\da-f]+)> Tj/g)].map(([, name, glyphs]) => glyphs.match(/.{4}/g)!.map((g) => letters.get(name)?.get(g) ?? '�').join(''))
}
const pages = (bytes: Uint8Array) => (text(bytes).match(/\/Type \/Page\b/g) ?? []).length

describe('report card PDFs', () => {
  it('puts two cards on each A4 page', () => {
    const three = reportCardsPdf([card('a', 'Ama Owusu'), card('b', 'Kofi Mensah'), card('c', 'Esi Boateng')])
    expect(isPdf(three)).toBe(true)
    expect(pages(three)).toBe(2)
  })

  it('handles a student with no results yet', () => {
    const empty = { ...card('d', 'Yaw Asante'), results: [], average: null, position: null }
    expect(isPdf(reportCardsPdf([empty]))).toBe(true)
  })

  it('shows what is owed for the term and from earlier terms, never a minus amount', () => {
    const billed = (billing: ReportCardData['billing']) => printed(reportCardsPdf([{ ...card('e', 'Ama Owusu'), billing }]))
    // Tuition 500 with 400 paid, an exam fee of 100 with 150 paid, and 300 left from last term.
    const both = billed({ totalMinor: 60_000, paidMinor: 55_000, owedMinor: 10_000, overpaidMinor: 5_000, earlierOwedMinor: 30_000 })
    expect(both).toContain('Billed: GHS 600.00  Paid: GHS 550.00 (50.00 over)')
    expect(both).toContain('Owed: GHS 100.00')
    expect(both).toContain('Owed from earlier terms: GHS 300.00')
    const onlyThisTerm = billed({ totalMinor: 60_000, paidMinor: 60_000, owedMinor: 0, overpaidMinor: 0, earlierOwedMinor: 0 })
    expect(onlyThisTerm).toContain('Owed: GHS 0.00')
    expect(onlyThisTerm).not.toMatch(/earlier terms|over\)/)
    // Nothing billed this term, but an older debt.
    expect(billed({ totalMinor: 0, paidMinor: 0, owedMinor: 0, overpaidMinor: 0, earlierOwedMinor: 30_000 })).toContain('Owed from earlier terms: GHS 300.00')
  })

  it('gives the same student the same remarks every time', () => {
    expect(teacherRemark(85, 'student-1')).toBe(teacherRemark(85, 'student-1'))
    expect(teacherRemark(85, 'student-1')).toBe(teacherRemark(80, 'student-1'))
    expect(teacherRemark(45, 'student-1')).toBe(teacherRemark(20, 'student-1'))
    expect(teacherRemark(79.9, 'student-1')).not.toBe(teacherRemark(80, 'student-1'))
    expect(headRemark(45, 'student-1', true)).toMatch(/promotion|Repeating|advancing|standard|teacher/i)
  })
})

describe('fee statement PDFs', () => {
  it('makes one page per invoice', () => {
    const statement = {
      invoiceNo: 'INV-2026-00001', studentName: 'ama owusu', studentNo: 'DEMO1-2026-0001', className: 'JHS 1',
      termName: 'Term 1', academicYear: '2026/2027', lines: [{ description: 'Tuition', amountMinor: 150_000 }],
      totalMinor: 150_000, paidMinor: 0,
    }
    const pdf = feeStatementsPdf('Demo Basic School', [statement, { ...statement, invoiceNo: 'INV-2026-00002' }])
    expect(isPdf(pdf)).toBe(true)
    expect(pages(pdf)).toBe(2)
  })

  it('says how much was paid with credit, so the payments and the total add up', () => {
    const statement = {
      invoiceNo: 'INV-2026-00004', studentName: 'ama owusu', studentNo: 'DEMO1-2026-0001', className: 'JHS 1',
      termName: 'Term 2', academicYear: '2026/2027', lines: [{ description: 'Tuition', amountMinor: 10_000 }],
      totalMinor: 10_000, paidMinor: 8_000,
    }
    expect(printed(feeStatementsPdf('Demo Basic School', [{ ...statement, creditUsedMinor: 5_000 }]))).toContain('GHS 50.00 of what was paid is credit')
    expect(printed(feeStatementsPdf('Demo Basic School', [{ ...statement, creditUsedMinor: 0 }, statement]))).not.toContain('credit')
  })

  it('says when a bill was paid over, instead of a minus amount', () => {
    const paidOver = printed(feeStatementsPdf('Demo Basic School', [{
      invoiceNo: 'INV-2026-00003', studentName: 'ama owusu', studentNo: 'DEMO1-2026-0001', className: 'JHS 1',
      termName: 'Term 1', academicYear: '2026/2027', lines: [{ description: 'Exam fee', amountMinor: 10_000 }],
      totalMinor: 10_000, paidMinor: 15_000,
    }]))
    expect(paidOver).toContain('Outstanding: GHS 0.00')
    expect(paidOver).toContain('GHS 50.00 was paid over this bill')
  })
})

describe('names with letters the built-in PDF fonts lack', () => {
  const statement = {
    invoiceNo: 'INV-1', studentName: 'ADWOA KƐSE', studentNo: 'KP-1', className: 'JHS 1', termName: 'Term 1', academicYear: '2026/2027',
    lines: [{ description: 'PTA (GH₵ 5 a week)', amountMinor: 5_000 }], totalMinor: 5_000, paidMinor: 0,
  }

  it('are printed as they are written, in tables too', () => {
    const onCard = inArimo(reportCardsPdf([{ ...card('f', 'akosua ɔfɔri'), results: [{ subject: 'Eʋegbe', ca: 40, exam: 80, total: 80, grade: 'A', remark: 'Excellent' }] }]))
    expect(onCard).toEqual(['Akosua Ɔfɔri', 'Eʋegbe'])
    const onStatement = inArimo(feeStatementsPdf('Kɔkɔɔ Preparatory', [statement]))
    expect(onStatement).toEqual(['KƆKƆƆ PREPARATORY', 'Adwoa Kɛse (KP-1)', 'PTA (GH₵ 5 a week)'])
  })

  it('put the font only in a PDF that needs it, and leave the rest of the page in the usual one', () => {
    const plain = reportCardsPdf([card('g', 'José Adéwalé')])
    expect(text(plain)).not.toContain('Arimo')
    const withLetters = reportCardsPdf([card('g', 'Akosua Ɔfɔri')])
    expect(inArimo(withLetters)).toEqual(['Akosua Ɔfɔri'])
    expect(printed(withLetters)).toContain('DEMO1-2026-0001')
    // Only the letters used go in, not the whole font (about 100 KB).
    expect(withLetters.length - plain.length).toBeLessThan(25_000)
  })

  it('keep their style, and give the page back its own font and style', () => {
    const doc = newPdf()
    for (const style of ['normal', 'bold', 'italic']) {
      doc.setFont('helvetica', style)
      doc.text(['Kofi', 'Ɔfɔri'], 10, 10)
      expect(doc.getFont()).toMatchObject({ fontName: 'helvetica', fontStyle: style })
    }
    expect(Object.fromEntries(Object.entries(doc.getFontList()).filter(([name]) => name === 'Arimo'))).toEqual({ Arimo: ['normal', 'bold', 'italic'] })
  })

  it('take the room their own font gives them, so that centred and wrapped text fits', () => {
    const doc = newPdf()
    const width = doc.getTextWidth('Akosua Ɔfɔri')
    doc.addFont('Arimo-normal.ttf', 'Check', 'normal'); doc.setFont('Check', 'normal')
    expect(width).toBeCloseTo(doc.getTextWidth('Akosua Ɔfɔri'), 5)
  })

  it('show a question mark for what no Latin font has, and join accents typed separately', () => {
    const doc = newPdf()
    doc.text('Ɔ 王 🎓', 10, 10); doc.text('Jose\u0301 Ɛ', 10, 20)
    expect(inArimo(new Uint8Array(doc.output('arraybuffer')))).toEqual(['Ɔ ? ?', 'José Ɛ'])
  })
})
