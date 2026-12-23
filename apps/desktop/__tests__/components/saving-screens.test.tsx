// @vitest-environment jsdom
// What people see around saving: the message about a save still waiting or
// partly saved, a new bill whose payment is refused, and trying again.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getStudents: vi.fn(), getInvoices: vi.fn(), getInvoice: vi.fn(), createInvoice: vi.fn(), recordPayment: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api, refreshOfflineCopy: vi.fn() }))

const push = vi.fn()
let search = 'studentId=st1'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), usePathname: () => path, useSearchParams: () => new URLSearchParams(search) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ can: () => true, user: { role: 'admin' }, school: { name: 'Test School' } }) }))
vi.mock('../../lib/terms', () => ({ useSelectedTerm: () => ['t1', vi.fn()], TermSelect: () => null }))

let notify: (label: string) => void = () => {}
const tryAgain = vi.fn().mockResolvedValue(undefined)
let path = '/dashboard/'
vi.mock('../../lib/offline/outbox', async (original) => ({
  ...await original<object>(),
  onWaiting: (fn: typeof notify) => { notify = fn; return () => {} },
  tryAgain,
}))
const sync = { pending: [] as object[], reviews: [] as object[], pushing: false, lastSyncAt: null, connection: 'online', readOnly: false }
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ ...sync }) }))

beforeEach(() => {
  vi.clearAllMocks()
  sync.pending = []; sync.reviews = []; search = 'studentId=st1'; path = '/dashboard/'
  api.getClasses.mockResolvedValue([])
  api.getStudents.mockResolvedValue([{ id: 'st1', name: 'Kofi', studentNo: 'ACS-1' }])
  api.getInvoices.mockResolvedValue([])
})

describe('the message about a save', () => {
  async function show() {
    const { default: OfflineSupport } = await import('../../components/layout/OfflineSupport')
    return render(React.createElement(OfflineSupport))
  }

  it('says a save is waiting for the server, until everything is sent', async () => {
    sync.pending = [{}]
    const { rerender } = await show()
    expect(screen.queryByRole('status')).toBeNull()
    act(() => notify('Attendance · 2026-09-08'))
    expect(screen.getByRole('status')).toHaveTextContent('Saved on this computer, waiting for the server (Attendance · 2026-09-08)')
    sync.pending = []
    const { default: OfflineSupport } = await import('../../components/layout/OfflineSupport')
    rerender(React.createElement(OfflineSupport))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says on every screen but its own that a change needs review, until it is closed or another one comes', async () => {
    const { default: OfflineSupport } = await import('../../components/layout/OfflineSupport')
    const again = () => rerender(React.createElement(OfflineSupport))
    sync.reviews = [{ opId: 'o1', status: 'rejected', label: 'Payment · GH₵ 200.00' }]
    const { rerender } = await show()
    expect(screen.getByRole('status')).toHaveTextContent('Needs review: Payment · GH₵ 200.00 (the server did not accept it)')
    expect(screen.getByRole('link', { name: 'Review' })).toHaveAttribute('href', '/sync')
    path = '/sync/'; again()
    expect(screen.queryByRole('status')).toBeNull()
    path = '/students/'; again()
    fireEvent.click(screen.getByRole('button', { name: 'Close this message' }))
    expect(screen.queryByRole('status')).toBeNull()

    sync.reviews = [...sync.reviews, { opId: 'o2', status: 'failed', label: 'Attendance · 2026-09-08' }]; again()
    expect(screen.getByRole('status')).toHaveTextContent('Needs review: Attendance · 2026-09-08 (the server could not save it)')
    sync.reviews = [...sync.reviews, { opId: 'o3', status: 'conflict', label: 'Edit student · Kofi' }]; again()
    expect(screen.getByRole('status')).toHaveTextContent('2 changes need your review')
  })
})

describe('recording a payment with a new charge', () => {
  it('bills once, even when the payment is refused and saved again', async () => {
    api.createInvoice.mockResolvedValue({ id: 'i1', invoiceNo: 'INV-1', totalMinor: 50_000, balanceMinor: 50_000 })
    api.recordPayment.mockRejectedValueOnce(new Error('Choose another method')).mockResolvedValueOnce({ id: 'p1' })
    const { default: Page } = await import('../../app/(app)/billing/new/page')
    render(React.createElement(Page))
    fireEvent.change(await screen.findByPlaceholderText('e.g. 1500.00'), { target: { value: '500' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 500.00'), { target: { value: '200' } })

    const form = document.querySelector('form')!
    fireEvent.submit(form)
    expect(await screen.findByText('Choose another method')).toBeInTheDocument()
    expect(screen.getByText('INV-1')).toBeInTheDocument()
    fireEvent.submit(form)
    await waitFor(() => expect(push).toHaveBeenCalledWith('/billing/invoice?id=i1'))
    expect(api.createInvoice).toHaveBeenCalledTimes(1)
    expect(api.recordPayment.mock.calls.map(([p]) => [p.invoiceId, p.amountMinor])).toEqual([['i1', 20_000], ['i1', 20_000]])
  })
})

describe('recording a payment while offline', () => {
  const bill = (id: string, studentId: string) =>
    ({ id, studentId, termId: 't1', invoiceNo: id.toUpperCase(), totalMinor: 50_000, balanceMinor: 50_000, status: 'issued', lines: [], payments: [] })
  async function show() {
    const { default: Page } = await import('../../app/(app)/billing/new/page')
    render(React.createElement(Page))
  }

  it('finds the bill it was opened for, even if the list kept here is older', async () => {
    search = 'studentId=st1&invoiceId=inv-1'
    api.getInvoice.mockResolvedValue(bill('inv-1', 'st1'))
    await show()
    expect(await screen.findByText('INV-1')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('e.g. 1500.00')).toBeNull()
  })

  it('never shows one pupil’s bills for another', async () => {
    api.getStudents.mockResolvedValue([{ id: 'st1', name: 'Kofi', studentNo: 'ACS-1' }, { id: 'st2', name: 'Ama', studentNo: 'ACS-2' }])
    api.getInvoices.mockImplementation(async ({ studentId }: { studentId: string }) => {
      if (studentId !== 'st1') throw new Error('You are offline')
      return [bill('inv-1', 'st1')]
    })
    await show()
    expect(await screen.findByText('INV-1')).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue(/Kofi/), { target: { value: 'st2' } })
    await waitFor(() => expect(screen.queryByText('INV-1')).toBeNull())
  })
})

describe('a bill with a payment still waiting', () => {
  it('offers to reverse only what the server has, even if its receipt was provisional at first', async () => {
    search = 'id=inv-1'
    const payment = (id: string, receiptNo: string, status: string) =>
      ({ id, receiptNo, status, isProvisional: true, studentId: 'st1', invoiceId: 'inv-1', amountMinor: 10_000, method: 'cash', paidAt: '2026-09-08T10:00:00.000Z', notes: null })
    api.getInvoice.mockResolvedValue({
      id: 'inv-1', studentId: 'st1', termId: 't1', termName: 'Term 1', className: 'JHS 1', studentName: 'Kofi', studentNo: 'ACS-1', invoiceNo: 'INV-1', status: 'issued',
      issuedAt: '2026-09-08T10:00:00.000Z', dueOn: null, notes: null, totalMinor: 50_000, paidMinor: 20_000, balanceMinor: 30_000, lines: [],
      payments: [payment('p1', 'RCT-1', 'success'), payment('p2', 'Pending sync', 'pending')],
    })
    const { default: Page } = await import('../../app/(app)/billing/invoice/page')
    render(React.createElement(Page))
    expect(await screen.findByText(/RCT-1/)).toBeInTheDocument()
    expect(screen.getByText(/Pending sync/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: 'Reverse' })).toHaveLength(1)
  })
})

describe('a payment the server kept failing on', () => {
  it('can be tried again or recorded as handed back, but not dismissed', async () => {
    const review = {
      opId: 'o1', type: 'payment.record', payload: { studentId: 'st1', amountMinor: 20_000 }, label: 'Payment · GH₵ 200.00',
      madeAt: '2026-09-08T10:00:00.000Z', userId: 'u1', schoolId: 's1', status: 'failed', receivedAt: '2026-09-08T10:02:00.000Z',
    }
    sync.reviews = [review]
    const { default: Page } = await import('../../app/(app)/sync/page')
    render(React.createElement(Page))
    expect(screen.getByText(/the server went wrong on it three times/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'It was handed back' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Keep as credit/ })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(tryAgain).toHaveBeenCalledWith(review)
  })
})
