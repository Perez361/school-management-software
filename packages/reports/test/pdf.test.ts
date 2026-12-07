// The templates run in Node (the API's background jobs) and make real PDFs.
import { describe, expect, it } from 'vitest'
import { reportCardsPdf, type ReportCardData } from '../src/report-cards'
import { feeStatementsPdf } from '../src/fee-statements'
import { headRemark, teacherRemark } from '../src/remarks'

const card = (id: string, name: string): ReportCardData => ({
  school: { name: 'Demo Basic School', reportNextTermName: 'Term 2', reportNextTermFeeMinor: 150_000 },
  term: { name: 'Term 1', sequence: 1, academicYear: '2026/2027' },
  student: { id, studentNo: 'DEMO1-2026-0001', name, gender: 'female', className: 'JHS 1' },
  results: [
    { subject: 'Mathematics', ca: 40, exam: 80, total: 80, grade: 'A', remark: 'Excellent' },
    { subject: 'English Language', ca: 30, exam: 60, total: 60, grade: 'C', remark: null },
  ],
  position: 3, classSize: 22,
  billing: { totalMinor: 158_000, paidMinor: 100_000, balanceMinor: 58_000 },
  attendance: { totalDays: 10, present: 9, absent: 1, late: 0, excused: 0 },
})

const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
const isPdf = (bytes: Uint8Array) => text(bytes.slice(0, 5)) === '%PDF-'
const pages = (bytes: Uint8Array) => (text(bytes).match(/\/Type \/Page\b/g) ?? []).length

describe('report card PDFs', () => {
  it('puts two cards on each A4 page', () => {
    const three = reportCardsPdf([card('a', 'Ama Owusu'), card('b', 'Kofi Mensah'), card('c', 'Esi Boateng')])
    expect(isPdf(three)).toBe(true)
    expect(pages(three)).toBe(2)
  })

  it('handles a student with no results yet', () => {
    const empty = { ...card('d', 'Yaw Asante'), results: [], position: null }
    expect(isPdf(reportCardsPdf([empty]))).toBe(true)
  })

  it('gives the same student the same remarks every time', () => {
    expect(teacherRemark(85, 'student-1')).toBe(teacherRemark(85, 'student-1'))
    expect(headRemark(45, 'student-1', true)).toMatch(/promotion|Repeating|advancing|standard|teacher/i)
  })
})

describe('fee statement PDFs', () => {
  it('makes one page per invoice', () => {
    const statement = {
      invoiceNo: 'INV-2026-00001', studentName: 'ama owusu', studentNo: 'DEMO1-2026-0001', className: 'JHS 1',
      termName: 'Term 1', academicYear: '2026/2027', lines: [{ description: 'Tuition', amountMinor: 150_000 }],
      totalMinor: 150_000, paidMinor: 0, balanceMinor: 150_000,
    }
    const pdf = feeStatementsPdf('Demo Basic School', [statement, { ...statement, invoiceNo: 'INV-2026-00002' }])
    expect(isPdf(pdf)).toBe(true)
    expect(pages(pdf)).toBe(2)
  })
})
