// @vitest-environment jsdom
// The same money entered twice: the question at the payment form, the list on
// the Billing page, and the choice for a payment that was refused.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import { ApiError } from '../../lib/http'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getStudents: vi.fn(), getInvoices: vi.fn(), getInvoice: vi.fn(), createInvoice: vi.fn(), recordPayment: vi.fn(),
  getDuplicatePayments: vi.fn(), markNotDuplicate: vi.fn(), reversePayment: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api, refreshOfflineCopy: vi.fn() }))
const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => '/', useSearchParams: () => new URLSearchParams('studentId=st1') }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
vi.mock('../../lib/terms', () => ({ useSelectedTerm: () => ['t1', vi.fn()], TermSelect: () => null }))
vi.mock('../../lib/live-data', () => ({ useLiveData: () => ({ version: 0, bump: vi.fn() }) }))
const recordAlreadyRecorded = vi.fn().mockResolvedValue(undefined)
vi.mock('../../lib/offline/outbox', async (original) => ({ ...await original<object>(), recordAlreadyRecorded }))
const sync = { pending: [], reviews: [] as object[], pushing: false, lastSyncAt: null, connection: 'online', readOnly: false }
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ ...sync }) }))

const recorded = (id: string, more: object = {}) => ({
  id, receiptNo: `RCT-${id}`, amountMinor: 20_000, method: 'cash', paidAt: '2026-09-08T10:12:00.000Z',
  recordedBy: 'Kofi Bursar', online: false, invoiceId: 'other-bill', invoiceNo: 'INV-7', ...more,
})
const looksLike = (id: string, details: object = {}) =>
  new ApiError(400, 'conflict', 'The payment is more than the balance owed', { possibleDuplicate: recorded(id), ...details })

beforeEach(() => {
  vi.clearAllMocks()
  api.recordPayment.mockReset()
  sync.reviews = []
  api.getClasses.mockResolvedValue([])
  api.getStudents.mockResolvedValue([{ id: 'st1', name: 'Ama Mensah', studentNo: 'ACS-1' }])
  api.getInvoices.mockResolvedValue([{ id: 'i1', invoiceNo: 'INV-1', studentId: 'st1', termId: 't1', totalMinor: 50_000, balanceMinor: 50_000 }])
})

describe('recording a payment that looks like one already recorded', () => {
  const YES = 'Yes, don’t record it again'
  const NO = 'No, it is another payment: record it'
  async function pay(amount = '200') {
    const { default: Page } = await import('../../app/(app)/billing/new/page')
    render(React.createElement(Page))
    await screen.findByText('INV-1')
    fireEvent.change(screen.getByPlaceholderText('e.g. 500.00'), { target: { value: amount } })
    fireEvent.submit(document.querySelector('form')!)
  }

  it('asks, says which payment, and records it when it is different money', async () => {
    api.recordPayment.mockRejectedValueOnce(looksLike('1')).mockRejectedValueOnce(looksLike('2')).mockResolvedValueOnce({ id: 'p3' })
    await pay()
    const question = await screen.findByRole('alertdialog', { name: 'Is this the same money?' })
    expect(question).toHaveTextContent(/GH₵ 200\.00 in cash, on 8 Sept? 2026 at \d\d:\d\d, recorded by Kofi Bursar \(receipt RCT-1\), on bill INV-7/)
    expect(push).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: NO }))
    expect(await screen.findByText(/receipt RCT-2/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: NO }))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/billing/invoice?id=i1'))
    expect(api.recordPayment.mock.calls.map(([p]) => p.notDuplicateOf)).toEqual([undefined, ['1'], ['1', '2']])
  })

  it('records nothing when it is the same money, and shows where it is', async () => {
    api.recordPayment.mockRejectedValueOnce(looksLike('1'))
    await pay()
    fireEvent.click(await screen.findByRole('button', { name: YES }))
    expect(push).toHaveBeenCalledWith('/billing/invoice?id=other-bill')
    expect(api.recordPayment).toHaveBeenCalledTimes(1)
  })

  it('takes the question away when the amount changes', async () => {
    api.recordPayment.mockRejectedValueOnce(looksLike('1'))
    await pay()
    await screen.findByRole('alertdialog')
    fireEvent.change(screen.getByPlaceholderText('e.g. 500.00'), { target: { value: '210' } })
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('does not offer to record it when the bill can’t take it, but says why that may be', async () => {
    api.recordPayment.mockRejectedValueOnce(looksLike('1', { balanceMinor: 0 }))
    await pay()
    expect(await screen.findByText(/more than the balance owed\. It may be the same money as a payment already recorded: .*RCT-1/)).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('shows the new bill it made, and does not bill again', async () => {
    api.getInvoices.mockResolvedValue([])
    api.createInvoice.mockResolvedValue({ id: 'new', invoiceNo: 'INV-9', totalMinor: 20_000, balanceMinor: 20_000 })
    api.recordPayment.mockRejectedValueOnce(looksLike('1')).mockRejectedValueOnce(looksLike('2'))
    const { default: Page } = await import('../../app/(app)/billing/new/page')
    render(React.createElement(Page))
    fireEvent.change(await screen.findByPlaceholderText('e.g. 1500.00'), { target: { value: '200' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 500.00'), { target: { value: '200' } })
    fireEvent.submit(document.querySelector('form')!)
    fireEvent.click(await screen.findByRole('button', { name: NO }))
    await screen.findByText(/receipt RCT-2/)
    expect(screen.getByRole('alertdialog')).toHaveTextContent('The new bill was created')
    fireEvent.click(screen.getByRole('button', { name: YES }))
    expect(push).toHaveBeenCalledWith('/billing/invoice?id=new')
    expect(api.createInvoice).toHaveBeenCalledTimes(1)
  })
})

describe('the list of possible duplicates on the Billing page', () => {
  const row = { studentId: 'st1', studentName: 'Ama Mensah', studentNo: 'ACS-1', payment: recorded('2', { receiptNo: 'RCT-2' }), other: recorded('1', { online: true, recordedBy: null }) }
  const onSettled = vi.fn()
  async function show() {
    const { default: Panel } = await import('../../app/(app)/billing/DuplicatePaymentsPanel')
    return render(React.createElement(Panel, { onSettled }))
  }

  it('settles each as different payments, or by reversing the second', async () => {
    api.getDuplicatePayments.mockResolvedValue([row])
    await show()
    const panel = await screen.findByRole('region', { name: 'Possible duplicate payments' })
    expect(within(panel).getByText(/First: GH₵ 200\.00 paid online.*RCT-1/)).toBeInTheDocument()
    expect(within(panel).getByText(/Second: GH₵ 200\.00 in cash.*Kofi Bursar.*RCT-2/)).toBeInTheDocument()

    // Changed their mind.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const reverse = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Same money: reverse the second' })) })
    await reverse()
    expect(api.reversePayment).not.toHaveBeenCalled()
    await reverse()
    expect(api.reversePayment).toHaveBeenCalledWith('2', 'The same money was entered twice')
    expect(confirm).toHaveBeenCalledTimes(2)

    api.getDuplicatePayments.mockResolvedValue([])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Two different payments' })) })
    expect(api.markNotDuplicate).toHaveBeenCalledWith('2')
    expect(onSettled).toHaveBeenCalledTimes(2)
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('says so when it could not be settled', async () => {
    api.getDuplicatePayments.mockResolvedValue([row])
    api.markNotDuplicate.mockRejectedValueOnce(new Error('No connection'))
    await show()
    fireEvent.click(await screen.findByRole('button', { name: 'Two different payments' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No connection')
    expect(onSettled).not.toHaveBeenCalled()
  })
})

describe('a refused payment that may be the same money', () => {
  const review = (details: object) => ({
    opId: 'o1', type: 'payment.record', payload: { studentId: 'st1', amountMinor: 20_000 }, label: 'Payment · GH₵ 200.00', madeAt: '2026-09-08T10:00:00.000Z',
    status: 'rejected', error: { code: 'conflict', message: 'The payment is more than the balance owed', details }, receivedAt: '2026-09-08T10:02:00.000Z',
  })
  async function show(details: object) {
    sync.reviews = [review(details)]
    const { default: Page } = await import('../../app/(app)/sync/page')
    render(React.createElement(Page))
  }

  it('names the payment it looks like, and can be settled as already recorded', async () => {
    await show({ balanceMinor: 0, possibleDuplicate: recorded('1') })
    expect(await screen.findByText(/same money as a payment already recorded for Ama Mensah: .*Kofi Bursar.*RCT-1/)).toBeInTheDocument()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Same money: already recorded' })) })
    expect(recordAlreadyRecorded).toHaveBeenCalledWith(sync.reviews[0])
  })

  it('does not offer that when there is no such payment', async () => {
    await show({ balanceMinor: 0 })
    expect(await screen.findByRole('button', { name: 'It was handed back' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /already recorded/ })).toBeNull()
  })
})
