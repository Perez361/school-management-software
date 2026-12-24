// @sms/shared/gradebook: how marks become CA totals, results, averages, grades
// and positions. The API, the desktop app (online and offline) and the PDFs all
// ask here, so they can't disagree.
//
//   CA         a pupil's scores ÷ what they were out of, out of 50 (two decimals)
//   Exam       entered out of 100, counts half
//   Total      CA + exam ÷ 2, out of 100 (one decimal)
//   Average    of a pupil's totals (one decimal)
//   Position   by average; equal averages share one (1, 2, 2, 4)
//
// The mark that is printed is the mark that counts: totals and averages are
// rounded to one decimal first, then graded and ranked. The sums are done in
// whole tenths and hundredths, because 0.1 + 0.2 is not 0.3 in a computer.

const SCALE = [
  { from: 80, grade: 'A', remark: 'Excellent' },
  { from: 70, grade: 'B', remark: 'Very Good' },
  { from: 60, grade: 'C', remark: 'Good' },
  { from: 50, grade: 'D', remark: 'Average' },
  { from: 40, grade: 'E', remark: 'Below Average' },
  { from: 0, grade: 'F', remark: 'Unsatisfactory' },
] as const

export type Grade = (typeof SCALE)[number]['grade']

/** A mark (three decimals at most) in whole tenths, halves going up. */
const inTenths = (mark: number) => Math.round(Math.round(mark * 1000) / 100)
const inHundredths = (n: number) => Math.round(n * 100)

/** The grade and remark for a total or an average, out of 100. */
export function gradeOf(mark: number): { grade: Grade; remark: string } {
  const { grade, remark } = SCALE.find((g) => inTenths(mark) >= g.from * 10) ?? SCALE[SCALE.length - 1]
  return { grade, remark }
}

/** CA out of 50 from a pupil's scores in one subject and term; null if they have none. */
export function caFromScores(scores: { score: number; maxScore: number }[]): number | null {
  const scored = scores.reduce((sum, s) => sum + inHundredths(s.score), 0)
  const outOf = scores.reduce((sum, s) => sum + inHundredths(s.maxScore), 0)
  return outOf === 0 ? null : Math.round((scored * 50 * 100) / outOf) / 100
}

/** A pupil's result in one subject: `ca` out of 50, `exam` out of 100. */
export function resultOf(ca: number, exam: number) {
  const total = inTenths(ca + exam / 2) / 10
  return { ca: inHundredths(ca) / 100, exam: inHundredths(exam) / 100, total, ...gradeOf(total) }
}

/** The average of a pupil's totals; null if they have none. */
export function averageOf(totals: number[]): number | null {
  if (totals.length === 0) return null
  return Math.round(totals.reduce((sum, t) => sum + inTenths(t), 0) / totals.length) / 10
}

export interface Standing {
  studentId: string
  average: number
  position: number
  /** How many subjects the average is of. */
  subjects: number
}

/** The pupils of one class in order, from their totals in every subject. */
export function rankClass(marks: { studentId: string; total: number }[]): Standing[] {
  const totals = new Map<string, number[]>()
  for (const { studentId, total } of marks) totals.set(studentId, [...(totals.get(studentId) ?? []), total])
  const ranked = [...totals].map(([studentId, own]) => ({ studentId, average: averageOf(own)!, position: 0, subjects: own.length }))
  ranked.sort((a, b) => b.average - a.average)
  ranked.forEach((s, i) => { s.position = i > 0 && s.average === ranked[i - 1].average ? ranked[i - 1].position : i + 1 })
  return ranked
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13
  return n + ((!teen && ['th', 'st', 'nd', 'rd'][n % 10]) || 'th')
}
