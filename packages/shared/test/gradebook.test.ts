import { describe, expect, it } from 'vitest'
import { averageOf, caFromScores, gradeOf, ordinal, rankClass, resultOf } from '../src/gradebook'

describe('grades', () => {
  it('has one scale, with an E', () => {
    const grades = [100, 80, 79.9, 70, 69.9, 60, 59.9, 50, 49.9, 45, 40, 39.9, 0].map((m) => gradeOf(m).grade)
    expect(grades).toEqual(['A', 'A', 'B', 'B', 'C', 'C', 'D', 'D', 'E', 'E', 'E', 'F', 'F'])
    expect([80, 70, 60, 50, 40, 39].map((m) => gradeOf(m).remark))
      .toEqual(['Excellent', 'Very Good', 'Good', 'Average', 'Below Average', 'Unsatisfactory'])
  })
})

describe('CA out of 50', () => {
  it('adds up the scores and what they were out of', () => {
    expect(caFromScores([{ score: 16, maxScore: 20 }, { score: 8, maxScore: 10 }])).toBe(40)
    expect(caFromScores([{ score: 7, maxScore: 20 }, { score: 3, maxScore: 10 }])).toBe(16.67)
    expect(caFromScores([{ score: 0.1, maxScore: 10 }, { score: 0.2, maxScore: 10 }])).toBe(0.75)
    expect(caFromScores([{ score: 20, maxScore: 20 }])).toBe(50)
  })

  it('tells no scores apart from a score of 0', () => {
    expect(caFromScores([])).toBeNull()
    expect(caFromScores([{ score: 0, maxScore: 10 }])).toBe(0)
  })
})

describe('a result', () => {
  it('is the CA plus half the exam', () => {
    expect(resultOf(40, 90)).toEqual({ ca: 40, exam: 90, total: 85, grade: 'A', remark: 'Excellent' })
    expect(resultOf(25, 50)).toEqual({ ca: 25, exam: 50, total: 50, grade: 'D', remark: 'Average' })
    expect(resultOf(0, 0)).toMatchObject({ total: 0, grade: 'F' })
    expect(resultOf(50, 100)).toMatchObject({ total: 100, grade: 'A' })
  })

  it('is graded on the total that is printed', () => {
    expect(resultOf(39.96, 80)).toMatchObject({ total: 80, grade: 'A' })
    expect(resultOf(39.95, 80)).toMatchObject({ total: 80, grade: 'A' })
    expect(resultOf(39.94, 80)).toMatchObject({ total: 79.9, grade: 'B' })
  })

  it('agrees with the database on every half, which it rounds up', () => {
    // As round(ca + exam / 2, 1) does in Postgres. Every CA with an exam that ends on a half.
    for (let ca = 0; ca <= 5000; ca++) {
      const thousandths = ca * 10 + 27_250
      expect(resultOf(ca / 100, 54.5).total).toBe(Number(`${Math.floor((thousandths + 50) / 1000)}.${Math.floor((thousandths + 50) / 100) % 10}`))
    }
  })
})

describe('averages and positions', () => {
  it('averages the printed totals to one decimal', () => {
    expect(averageOf([])).toBeNull()
    expect(averageOf([70.1, 70.2])).toBe(70.2)
    expect(averageOf([71.4, 71.4, 71.5])).toBe(71.4)
    expect(averageOf([0.1, 0.2])).toBe(0.2)
  })

  it('gives equal averages the same position', () => {
    const marks = (studentId: string, ...totals: number[]) => totals.map((total) => ({ studentId, total }))
    expect(rankClass([])).toEqual([])
    expect(rankClass([
      ...marks('esi', 60), ...marks('kofi', 90, 80), ...marks('ama', 71.4, 71.4, 71.5), ...marks('yaw', 71.4),
    ])).toEqual([
      { studentId: 'kofi', average: 85, position: 1, subjects: 2 },
      { studentId: 'ama', average: 71.4, position: 2, subjects: 3 },
      { studentId: 'yaw', average: 71.4, position: 2, subjects: 1 },
      { studentId: 'esi', average: 60, position: 4, subjects: 1 },
    ])
  })

  it('writes positions as people say them', () => {
    expect([1, 2, 3, 4, 10, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(ordinal)).toEqual(
      ['1st', '2nd', '3rd', '4th', '10th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st', '111th', '112th'])
  })
})
