import { describe, expect, it } from 'vitest'
import { addBills, addTotals, collectionRate, feeAccount, leftOf, owedOn, paidOver, usedElsewhere } from '../src/fees'

// Tuition 500 with 400 paid, and an exam fee of 100 with 150 paid.
const tuition = { id: 'tuition', totalMinor: 50_000, paidMinor: 40_000 }
const examFee = { id: 'exam', totalMinor: 10_000, paidMinor: 15_000 }
const payment = (amountMinor: number, more: { id?: string; invoiceId?: string; status?: string; paidAt?: string; usedOn?: { amountMinor: number }[]; givenBack?: { amountMinor: number }[] } = {}) => ({ id: 'p', invoiceId: null, status: 'success', amountMinor, ...more })

describe('one bill', () => {
  it('is owed on or paid over, never both and never below zero', () => {
    expect([owedOn(tuition), paidOver(tuition)]).toEqual([10_000, 0])
    expect([owedOn(examFee), paidOver(examFee)]).toEqual([0, 5_000])
    expect([owedOn({ totalMinor: 500, paidMinor: 500 }), paidOver({ totalMinor: 500, paidMinor: 500 })]).toEqual([0, 0])
  })
})

describe('bills added up', () => {
  it('keeps what was paid over one bill apart from what is owed on another', () => {
    expect(addBills([tuition, examFee])).toEqual({ totalMinor: 60_000, collectedMinor: 55_000, outstandingMinor: 10_000, overpaidMinor: 5_000 })
  })

  it('gives the same total whether bills or classes are added', () => {
    expect(addTotals([addBills([tuition]), addBills([examFee])])).toEqual(addBills([tuition, examFee]))
    expect(addTotals([])).toEqual(addBills([]))
  })
})

describe('the collection rate', () => {
  it('is the share of the bills that has been paid', () => {
    expect(collectionRate(addBills([tuition, examFee]))).toBe(83) // 500 of 600
    expect(collectionRate({ totalMinor: 30_000, outstandingMinor: 20_000 })).toBe(33)
    expect(collectionRate({ totalMinor: 30_000, outstandingMinor: 10_000 })).toBe(67)
    expect(collectionRate({ totalMinor: 30_000, outstandingMinor: 30_000 })).toBe(0)
  })

  it('is never over 100, and only 100 when nothing is owed', () => {
    expect(collectionRate(addBills([examFee]))).toBe(100)
    expect(collectionRate({ totalMinor: 1_000_000, outstandingMinor: 1 })).toBe(99)
  })

  it('is unknown when nothing was billed', () => {
    expect(collectionRate(addBills([]))).toBeNull()
  })
})

describe('a pupil’s fees', () => {
  it('shows what is owed and the credit side by side', () => {
    const account = feeAccount([tuition, examFee], [])
    expect(account).toMatchObject({ billedMinor: 60_000, paidMinor: 55_000, owedMinor: 10_000, creditMinor: 5_000 })
    expect(account.credits).toEqual([{ amountMinor: 5_000, bill: examFee, payment: null }])
  })

  it('counts a payment on no bill as credit, and as paid', () => {
    const loose = payment(3_000)
    const account = feeAccount([tuition, examFee], [loose])
    expect(account).toMatchObject({ paidMinor: 58_000, owedMinor: 10_000, creditMinor: 8_000 })
    expect(account.credits).toContainEqual({ amountMinor: 3_000, bill: null, payment: loose })
  })

  it('leaves out payments that are on a bill already, or were reversed', () => {
    const others = [payment(40_000, { invoiceId: 'tuition' }), payment(3_000, { status: 'reversed' })]
    expect(feeAccount([tuition], others)).toEqual(feeAccount([tuition], []))
  })

  it('takes credit that was used on a bill off the credit, and counts it as paid once', () => {
    // 100 on no bill, and 60 of it used on the tuition, which had 400 of 500 paid.
    const partUsed = payment(10_000, { usedOn: [{ amountMinor: 4_000 }, { amountMinor: 2_000 }] })
    const account = feeAccount([{ ...tuition, paidMinor: 46_000 }], [partUsed])
    expect(usedElsewhere(partUsed)).toBe(6_000)
    expect(account).toMatchObject({ billedMinor: 50_000, paidMinor: 50_000, owedMinor: 4_000, creditMinor: 4_000 })
    expect(account.credits).toEqual([{ amountMinor: 4_000, bill: null, payment: partUsed }])
  })

  it('says which payment on a bill the credit came from: the last one, as far as it goes', () => {
    const cash = payment(6_000, { id: 'cash', invoiceId: 'exam', paidAt: '2026-10-01T09:00:00Z' })
    const online = payment(5_000, { id: 'online', invoiceId: 'exam', paidAt: '2026-10-02T09:00:00Z' })
    const twice = payment(4_000, { id: 'twice', invoiceId: 'exam', paidAt: '2026-10-03T09:00:00Z' })
    expect(feeAccount([examFee], [cash, online, twice]).credits).toEqual([
      { amountMinor: 4_000, bill: examFee, payment: twice }, { amountMinor: 1_000, bill: examFee, payment: online },
    ])
  })

  it('no longer counts money that was given back', () => {
    // 100 on no bill, 20 used on a bill and 30 given back.
    const loose = payment(10_000, { usedOn: [{ amountMinor: 2_000 }], givenBack: [{ amountMinor: 1_000 }, { amountMinor: 2_000 }] })
    expect(leftOf(loose)).toBe(5_000)
    expect(feeAccount([{ ...tuition, paidMinor: 42_000 }], [loose])).toMatchObject({ paidMinor: 47_000, owedMinor: 8_000, creditMinor: 5_000 })
    expect(feeAccount([], [payment(3_000, { givenBack: [{ amountMinor: 3_000 }] })])).toMatchObject({ paidMinor: 0, creditMinor: 0, credits: [] })
  })

  it('has no credit left once all of it was used', () => {
    const allUsed = payment(10_000, { usedOn: [{ amountMinor: 10_000 }] })
    expect(feeAccount([{ ...tuition, paidMinor: 50_000 }], [allUsed])).toMatchObject({ paidMinor: 50_000, owedMinor: 0, creditMinor: 0, credits: [] })
    expect(usedElsewhere({})).toBe(0)
  })

  it('always adds up: billed − paid = owed − credit', () => {
    for (const [bills, payments] of [[[], []], [[tuition], []], [[examFee], [payment(700)]], [[tuition, examFee], [payment(12_345)]]] as const) {
      const a = feeAccount([...bills], [...payments])
      expect(a.billedMinor - a.paidMinor).toBe(a.owedMinor - a.creditMinor)
    }
  })
})
