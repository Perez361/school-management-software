// Paying fees online, from the payer's side: when to ask, and what answers mean.
import { describe, expect, it } from 'vitest'
import {
  afterCheck, afterCheckFailed, CHECK_FOR_MS, checkoutMessage, isSettled, nextCheckIn, payerBack, startWatch, stopWatch,
  type CheckoutAnswer,
} from '../src/checkout'

/** What the server says while nothing has happened yet. */
const answer: CheckoutAnswer = { status: 'pending', receiptNo: null, paystackStatus: null, creditMinor: 0 }
const pending = (paystackStatus: string | null = null): CheckoutAnswer => ({ ...answer, paystackStatus })
const money = (minor: number) => `GH₵ ${(minor / 100).toFixed(2)}`

describe('reading answers', () => {
  it('shows the receipt once paid, with any part the bill no longer needed', () => {
    const w = afterCheck(startWatch(0, { payerBack: true }), { ...answer, status: 'success', receiptNo: 'RCT-000431', creditMinor: 50_000 }, 1_000)
    expect(w.state).toEqual({ kind: 'paid', receiptNo: 'RCT-000431', creditMinor: 50_000 })
    expect(isSettled(w.state)).toBe(true)
    expect(nextCheckIn(w, 1_000)).toBeNull()
    expect(checkoutMessage(w.state, 'payer', money).text).toMatch(/GH₵ 500.00 is kept as credit/)
  })

  it('tells a declined payment and one the daily check closed apart', () => {
    expect(afterCheck(startWatch(0), { ...answer, status: 'failed' }, 1).state.kind).toBe('failed')
    expect(afterCheck(startWatch(0), { ...answer, status: 'abandoned' }, 1).state.kind).toBe('notPaid')
  })

  it('waits for the payer to approve a mobile money prompt', () => {
    const w = afterCheck(startWatch(0, { payerBack: true }), pending('ongoing'), 0)
    expect(w.state.kind).toBe('waitingApproval')
    expect(checkoutMessage(w.state, 'payer', money).text).toMatch(/Approve the mobile money prompt/)
  })

  it('says nothing was paid only once the payer has left the page, twice and a few seconds on', () => {
    // Still on Paystack's page: "abandoned" just means not paid yet.
    let onPage = startWatch(0)
    for (const t of [3_000, 6_000, 10_000]) onPage = afterCheck(onPage, pending('abandoned'), t)
    expect(onPage.state.kind).toBe('confirming')

    let w = payerBack(onPage, 20_000)
    w = afterCheck(w, pending('abandoned'), 20_000)
    expect(w.state.kind).toBe('confirming') // one answer is not enough
    w = afterCheck(w, pending('abandoned'), 23_000)
    expect(w.state.kind).toBe('confirming') // nor three seconds
    w = afterCheck(w, pending('abandoned'), 26_000)
    expect(w.state.kind).toBe('notPaid')
    expect(checkoutMessage(w.state, 'school', money).text).toMatch(/Nothing was charged/)
  })

  it('starts counting again when Paystack has the payment under way', () => {
    let w = startWatch(0, { payerBack: true })
    w = afterCheck(w, pending('abandoned'), 0)
    w = afterCheck(w, pending('ongoing'), 3_000)
    w = afterCheck(w, pending('abandoned'), 6_000)
    expect(w.state.kind).toBe('confirming')
  })
})

describe('when to ask', () => {
  it('asks quickly at first, then less often', () => {
    let w = startWatch(0, { payerBack: true })
    const waits: number[] = []
    let now = 0
    for (let i = 0; i < 12; i++) {
      const wait = nextCheckIn(w, now)!
      waits.push(wait)
      now += wait
      w = afterCheck(w, pending('ongoing'), now)
    }
    expect(waits.slice(0, 3)).toEqual([3_000, 3_000, 4_000])
    expect(waits.at(-1)).toBe(30_000)
  })

  it('hands over after 15 minutes without an answer', () => {
    let w = startWatch(0, { payerBack: true })
    let now = 0
    while (!isSettled(w.state)) {
      now += nextCheckIn(w, now)!
      w = afterCheck(w, pending('pending'), now)
    }
    expect(w.state.kind).toBe('handedOver')
    expect(now).toBe(CHECK_FOR_MS)
    expect(checkoutMessage(w.state, 'payer', money).text).toMatch(/notification/)
  })

  it('keeps trying through failed checks, then hands over', () => {
    let w = afterCheckFailed(startWatch(0, { payerBack: true }), 1_000)
    expect(w.state.kind).toBe('confirming')
    w = afterCheckFailed(w, CHECK_FOR_MS)
    expect(w.state.kind).toBe('handedOver')
  })

  it('gives the payer a fresh 15 minutes, with quick checks, from when they come back', () => {
    let w = startWatch(0)
    for (let i = 0; i < 9; i++) w = afterCheck(w, pending('abandoned'), (i + 1) * 60_000)
    expect(nextCheckIn(w, 9 * 60_000)).toBe(30_000)
    w = payerBack(w, 10 * 60_000)
    expect(nextCheckIn(w, 10 * 60_000)).toBe(3_000)
    expect(afterCheck(w, pending('pending'), 20 * 60_000).state.kind).toBe('confirming')
    expect(afterCheck(w, pending('pending'), 25 * 60_000).state.kind).toBe('handedOver')
  })

  it('stops when someone stops waiting', () => {
    const w = stopWatch(startWatch(0))
    expect(w.state.kind).toBe('handedOver')
    expect(nextCheckIn(w, 0)).toBeNull()
  })
})
