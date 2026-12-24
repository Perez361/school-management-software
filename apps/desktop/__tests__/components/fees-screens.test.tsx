// @vitest-environment jsdom
// The same pupil on every screen: Tuition 500 with 400 paid, and an exam fee
// of 100 with 150 paid. They owe 100 and have 50 credit, never 50 or −50.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'

vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getInvoices: vi.fn(), getInvoice: vi.fn(), getInvoiceTotals: vi.fn(), getPayments: vi.fn(), getStudent: vi.fn(), getResults: vi.fn(),
  getDashboard: vi.fn(), reversePayment: vi.fn(), giveBack: vi.fn(), undoGiveBack: vi.fn(), payWithCredit: vi.fn(), takeBackCredit: vi.fn(),
}
let connection = 'online'
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ connection }) }))
vi.mock('../../lib/api', () => ({ api }))
let search = ''
const router = { push: vi.fn(), replace: vi.fn() }
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/', useSearchParams: () => new URLSearchParams(search) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
let role = 'admin'
const can = (what: string) => role === 'admin' || what !== 'settings'
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ can, user: { role }, school: { name: 'Test School' } }) }))
vi.mock('../../lib/terms', () => ({ useSelectedTerm: () => ['t1', vi.fn()], TermSelect: () => null, useTerms: () => ({ currentTerm: { id: 't1', label: 'Term 1' } }) }))
vi.mock('../../app/(app)/billing/DuplicatePaymentsPanel', () => ({ default: () => null }))
vi.mock('../../app/(app)/billing/PaymentCheckPanel', () => ({ default: () => null }))
vi.mock('../../app/(app)/billing/invoice/OnlinePayment', () => ({ OnlinePaymentPanel: () => null, paymentInProgress: () => false }))
vi.mock('../../app/(app)/dashboard/DashboardCharts', () => ({ default: () => null }))

const notifications: object[] = []
vi.mock('../../lib/notifications-context', () => ({ useNotifications: () => ({ notifications, panelOpen: true, closePanel: vi.fn(), dismiss: vi.fn(), dismissAll: vi.fn(), refresh: vi.fn(), loading: false }) }))

const bill = (id: string, totalMinor: number, paidMinor: number, more = {}) => ({
  id, invoiceNo: id.toUpperCase(), status: 'issued', issuedAt: '2026-09-08', termId: 't1', termName: 'Term 1', studentId: 'st1', studentName: 'Ama',
  studentNo: 'A-1', classId: 'c1', className: 'JHS 1', totalMinor, paidMinor, balanceMinor: totalMinor - paidMinor, ...more,
})
const tuition = bill('tuition', 50_000, 40_000)
const examFee = bill('exam', 10_000, 15_000)
const online = { id: 'p9', receiptNo: 'RCT-9', studentId: 'st1', invoiceId: null, amountMinor: 3_000, method: 'mobile_money', status: 'success', paidAt: '2026-12-01', paystackReference: 'FEE-9' }

/** The figure under a heading on a card. */
const figure = (label: string) => screen.getByText(label).nextElementSibling!.textContent

beforeEach(() => {
  vi.clearAllMocks()
  search = ''; role = 'admin'; connection = 'online'
  api.getClasses.mockResolvedValue([{ id: 'c1', name: 'JHS 1' }])
  api.getInvoices.mockResolvedValue([tuition, examFee])
  api.getPayments.mockResolvedValue([])
  api.getResults.mockResolvedValue([])
  api.getStudent.mockResolvedValue({ id: 'st1', name: 'Ama', studentNo: 'A-1', gender: 'female', dateOfBirth: '2013-03-14', classId: 'c1', className: 'JHS 1', status: 'active' })
})

describe('the Billing page', () => {
  async function show(query = '') {
    search = query
    const { default: Billing } = await import('../../app/(app)/billing/page')
    render(React.createElement(Billing))
    await screen.findByText('TUITION', {}, { timeout: 5_000 }).catch(() => {})
  }

  it('keeps what was paid over apart from what is owed, and from the collection rate', async () => {
    await show()
    expect(figure('Total Billed')).toBe('GH₵ 600.00')
    expect(figure('Collected')).toBe('GH₵ 550.00')
    expect(screen.getByText('1 fully paid · includes GH₵ 50.00 paid over')).toBeInTheDocument()
    expect(figure('Outstanding')).toBe('GH₵ 100.00')
    expect(screen.getByText('83%')).toBeInTheDocument()
    const exam = screen.getByText('EXAM').closest('tr')!
    expect(exam).toHaveTextContent('50.00 paid over')
    expect(exam).not.toHaveTextContent('-50.00')
  })

  it('shows only some bills when asked, with the totals still of all of them', async () => {
    await show('status=owing')
    expect(screen.queryByText('EXAM')).toBeNull()
    expect(figure('Total Billed')).toBe('GH₵ 600.00')
    expect(screen.getByText(/1 fully paid/)).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('Has Balance'), { target: { value: 'paid' } })
    expect(screen.getByText('EXAM')).toBeInTheDocument()
    expect(screen.queryByText('TUITION')).toBeNull()
    expect(figure('Outstanding')).toBe('GH₵ 100.00')
  })

  it('has no rate, and no made-up zero per cent, while nothing is billed', async () => {
    api.getInvoices.mockResolvedValue([])
    await show()
    await screen.findByText('No invoices for this term yet')
    expect(screen.getByText('Collection Rate').parentElement!.nextElementSibling).toHaveTextContent('—')
  })
})

describe('the dashboard', () => {
  const dashboard = (fees: object, feesByClass: object[]) => ({
    termId: 't1', totals: { students: 1, parents: 1, staff: 1, classes: 1 }, gender: { male: 0, female: 1 },
    enrolmentByClass: [{ classId: 'c1', className: 'JHS 1', students: 1 }], fees, feesByClass, topStudents: [],
  })

  it('has no rate while it loads or while nothing is billed, as the Billing page', async () => {
    let answer: (d: object) => void = () => {}
    api.getDashboard.mockReturnValue(new Promise((done) => { answer = done }))
    const { default: Dashboard } = await import('../../app/(app)/dashboard/page')
    render(React.createElement(Dashboard))
    expect(figure('Fees Collected')).toBe('—')
    expect(document.body).not.toHaveTextContent('0%')
    answer(dashboard({ totalMinor: 0, collectedMinor: 0, outstandingMinor: 0, overpaidMinor: 0 }, []))
    expect(await screen.findAllByText('nothing billed')).toHaveLength(2) // the band, and the class
    expect(figure('Fees Collected')).toBe('0.00')
    expect(document.body).not.toHaveTextContent('0%')
  })

  it('has the same rate as the Billing page', async () => {
    const fees = { totalMinor: 60_000, collectedMinor: 55_000, outstandingMinor: 10_000, overpaidMinor: 5_000 }
    api.getDashboard.mockResolvedValue(dashboard(fees, [{ classId: 'c1', className: 'JHS 1', ...fees }]))
    const { default: Dashboard } = await import('../../app/(app)/dashboard/page')
    render(React.createElement(Dashboard))
    expect(await screen.findByText('GH₵ · 83% of billed · incl. 50.00 paid over')).toBeInTheDocument()
    expect(screen.getAllByText('83%')).toHaveLength(2) // the class, and all classes
  })
})

describe('one bill', () => {
  it('says what was paid over instead of showing a minus amount', async () => {
    search = 'id=exam'
    api.getInvoice.mockResolvedValue({ ...examFee, lines: [], payments: [] })
    const { default: Invoice } = await import('../../app/(app)/billing/invoice/Invoice')
    render(React.createElement(Invoice))
    expect(await screen.findByText(/Fully paid: nothing is owed/)).toHaveTextContent('GH₵ 50.00 was paid over and is kept as credit.')
    expect(document.body).not.toHaveTextContent('-50.00')
  })
})

describe('using credit on one bill', () => {
  const lines = [{ id: 'l1', description: 'Tuition', amountMinor: 50_000, feeItemId: null }]
  const credit = { id: 'use1', amountMinor: 5_000, paymentId: 'p2', receiptNo: 'RCT-2', usedAt: '2026-12-23T10:00:00Z' }
  async function show(detail: object) {
    search = 'id=tuition'
    api.getInvoice.mockResolvedValue({ ...tuition, lines, payments: [], credits: [], ...detail })
    const { default: Invoice } = await import('../../app/(app)/billing/invoice/Invoice')
    render(React.createElement(Invoice))
    await screen.findByText('Payments')
  }

  it('offers the pupil’s credit where it is owed, for as much as fits, and shows it on the bill', async () => {
    await show({ pupilCreditMinor: 5_000 })
    expect(screen.getByRole('region', { name: 'Credit' })).toHaveTextContent('Ama has GH₵ 50.00 of credit.')
    fireEvent.click(screen.getByRole('button', { name: 'Use on this bill' }))
    expect(screen.getByLabelText(/Amount/)).toHaveValue('50.00')
    expect(screen.getByText('GH₵ 50.00 will still be owed on it, and no credit is left.')).toBeInTheDocument()
    api.payWithCredit.mockResolvedValue({})
    api.getInvoice.mockResolvedValue({ ...tuition, paidMinor: 45_000, balanceMinor: 5_000, lines, payments: [], credits: [credit], pupilCreditMinor: 0 })
    fireEvent.click(screen.getByRole('button', { name: 'Use GH₵ 50.00' }))
    expect(await screen.findByText('From credit · receipt RCT-2')).toBeInTheDocument()
    expect(api.payWithCredit).toHaveBeenCalledWith('tuition', { id: expect.any(String), amountMinor: 5_000 })
    expect(screen.queryByRole('region', { name: 'Credit' })).toBeNull()
  })

  it('says when the amount is more than there is', async () => {
    await show({ pupilCreditMinor: 5_000 })
    fireEvent.click(screen.getByRole('button', { name: 'Use on this bill' }))
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '60' } })
    expect(screen.getByText('That is more than the GH₵ 50.00 of credit')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Use credit' })).toBeDisabled()
  })

  it.each([['no credit', { pupilCreditMinor: 0 }], ['a paid bill', { pupilCreditMinor: 5_000, paidMinor: 50_000, balanceMinor: 0 }], ['a copy kept before credit could be used', { credits: undefined }]])('has nothing to use with %s', async (_what, detail) => {
    await show(detail)
    expect(screen.queryByRole('region', { name: 'Credit' })).toBeNull()
  })

  it('needs a connection', async () => {
    connection = 'offline'
    await show({ pupilCreditMinor: 5_000 })
    expect(screen.getByRole('button', { name: 'Use on this bill' })).toBeDisabled()
  })

  it('sends exactly the same again after a lost answer', async () => {
    const { ApiError } = await import('../../lib/http')
    await show({ pupilCreditMinor: 5_000 })
    fireEvent.click(screen.getByRole('button', { name: 'Use on this bill' }))
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: '20' } })
    api.payWithCredit.mockRejectedValueOnce(new ApiError(0, 'offline', 'Cannot reach the server')).mockResolvedValue({})
    fireEvent.click(screen.getByRole('button', { name: 'Use GH₵ 20.00' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/it won’t be saved twice/)
    expect(screen.getByLabelText(/Amount/)).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.queryByRole('form', { name: 'Use credit' })).toBeNull())
    expect(api.payWithCredit).toHaveBeenCalledTimes(2)
    expect(api.payWithCredit.mock.calls[1]).toEqual(api.payWithCredit.mock.calls[0])
  })

  it('takes it off again, with a reason', async () => {
    vi.stubGlobal('prompt', () => 'Wrong bill')
    await show({ credits: [credit], paidMinor: 45_000, balanceMinor: 5_000 })
    api.takeBackCredit.mockResolvedValue({})
    api.getInvoice.mockResolvedValue({ ...tuition, lines, payments: [], credits: [], pupilCreditMinor: 5_000 })
    fireEvent.click(screen.getByRole('button', { name: 'Take off' }))
    expect(await screen.findByRole('button', { name: 'Use on this bill' })).toBeInTheDocument()
    expect(api.takeBackCredit).toHaveBeenCalledWith('use1', 'Wrong bill')
  })

  it('says which bill a payment is paying, and to take it off there before reversing', async () => {
    const asked = vi.fn(() => 'Entered twice')
    vi.stubGlobal('prompt', asked)
    const paid = { id: 'p2', receiptNo: 'RCT-2', invoiceId: 'tuition', amountMinor: 15_000, method: 'cash', status: 'success', paidAt: '2026-12-01', notes: null, paystackReference: null }
    await show({ payments: [{ ...paid, usedOn: [{ invoiceId: 'books', invoiceNo: 'BOOKS', amountMinor: 5_000 }] }] })
    expect(screen.getByText('BOOKS').closest('a')).toHaveAttribute('href', '/billing/invoice?id=books')
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }))
    expect(screen.getByText('GH₵ 50.00 of this payment was used as credit on BOOKS. Take it off there first.')).toBeInTheDocument()
    expect(asked).not.toHaveBeenCalled()
    expect(api.reversePayment).not.toHaveBeenCalled()
  })
})

describe('giving money back from one bill', () => {
  // The exam fee of 100: 50 in cash, then 100 online, so 50 of the online payment is credit.
  const cash = { id: 'p1', receiptNo: 'RCT-1', invoiceId: 'exam', amountMinor: 5_000, method: 'cash', status: 'success', paidAt: '2026-12-01T09:00:00Z', notes: null, paystackReference: null }
  const paidOnline = { ...cash, id: 'p2', receiptNo: 'RCT-2', amountMinor: 10_000, method: 'mobile_money', paidAt: '2026-12-01T10:00:00Z', paystackReference: 'FEE-2' }
  const rowOf = (receipt: string) => screen.getByText(new RegExp(`^${receipt} · `)).parentElement!.parentElement!
  async function show(detail: object = {}) {
    search = 'id=exam'
    api.getInvoice.mockResolvedValue({ ...examFee, lines: [], payments: [cash, paidOnline], credits: [], pupilCreditMinor: 5_000, ...detail })
    const { default: Invoice } = await import('../../app/(app)/billing/invoice/Invoice')
    render(React.createElement(Invoice))
    await screen.findByText('Payments')
  }
  const fill = (row: HTMLElement, what: RegExp, value: string) => fireEvent.change(within(row).getByLabelText(what), { target: { value } })

  it('fills in the credit, keeps the bill paid, and records it with the day and the reason', async () => {
    await show()
    const row = rowOf('RCT-2')
    expect(within(row).queryByRole('button', { name: /Refund|Reverse/ })).toBeNull() // it was paid online
    fireEvent.click(within(row).getByRole('button', { name: 'Give back' }))
    expect(within(row).getByLabelText(/Amount/)).toHaveValue('50.00')
    expect(row).toHaveTextContent('The app doesn’t send any money.')
    expect(row).toHaveTextContent('This is credit, so EXAM stays paid.')
    const save = within(row).getByRole('button', { name: 'Record GH₵ 50.00 given back' })
    expect(save).toBeDisabled() // no reason yet
    fill(row, /How/, 'mobile_money'); fill(row, /Day/, '2026-12-20'); fill(row, /Why/, 'Paid twice')
    api.giveBack.mockResolvedValue(undefined)
    const givenBack = [{ id: 'g1', amountMinor: 5_000, method: 'mobile_money', givenOn: '2026-12-20', reason: 'Paid twice' }]
    api.getInvoice.mockResolvedValue({ ...examFee, paidMinor: 10_000, balanceMinor: 0, lines: [], payments: [cash, { ...paidOnline, givenBack }], credits: [], pupilCreditMinor: 0 })
    fireEvent.click(save)
    expect(await screen.findByText(/given back on 20 Dec 2026 \(mobile money\)/)).toHaveTextContent('GH₵ 50.00')
    expect(api.giveBack).toHaveBeenCalledWith('p2', { id: expect.any(String), amountMinor: 5_000, method: 'mobile_money', givenOn: '2026-12-20', reason: 'Paid twice' })
    expect(screen.queryByRole('form', { name: 'Give back' })).toBeNull()
  })

  it('says when the bill will be owed again, and never gives back more than the payment', async () => {
    await show()
    const row = rowOf('RCT-2')
    fireEvent.click(within(row).getByRole('button', { name: 'Give back' }))
    fill(row, /Amount/, '100')
    expect(row).toHaveTextContent('GH₵ 50.00 of this is paying EXAM, so the bill will owe it again.')
    fill(row, /Amount/, '100.01'); fill(row, /Why/, 'Paid twice')
    expect(row).toHaveTextContent('Only GH₵ 100.00 of this payment can be given back')
    expect(within(row).getByRole('button', { name: 'Record it' })).toBeDisabled()
    // A payment that isn't credit is filled in whole.
    const other = rowOf('RCT-1')
    fireEvent.click(within(other).getByRole('button', { name: 'Give back' }))
    expect(within(other).getByLabelText(/Amount/)).toHaveValue('50.00')
    expect(other).toHaveTextContent('GH₵ 50.00 of this is paying EXAM')
  })

  it('undoes a record made by mistake, and doesn’t reverse a payment while it stands', async () => {
    vi.stubGlobal('prompt', () => 'Wrong pupil')
    const givenBack = [{ id: 'g1', amountMinor: 2_000, method: 'cash', givenOn: '2026-12-20', reason: 'Paid twice' }]
    await show({ payments: [{ ...cash, givenBack }] })
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }))
    expect(screen.getByText('Some of this payment was given back. Undo that first.')).toBeInTheDocument()
    expect(api.reversePayment).not.toHaveBeenCalled()
    api.undoGiveBack.mockResolvedValue(undefined)
    api.getInvoice.mockResolvedValue({ ...examFee, lines: [], payments: [cash], credits: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await waitFor(() => expect(screen.queryByText(/given back on/)).toBeNull())
    expect(api.undoGiveBack).toHaveBeenCalledWith('g1', 'Wrong pupil')
  })

  it('is for administrators; an accountant can still reverse a mistake', async () => {
    role = 'accountant'
    await show({ payments: [{ ...cash, givenBack: [{ id: 'g1', amountMinor: 1_000, method: 'cash', givenOn: '2026-12-20', reason: 'Paid twice' }] }] })
    expect(screen.queryByRole('button', { name: /Give back|Undo/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Reverse' })).toBeInTheDocument()
  })

  it('needs a connection', async () => {
    connection = 'offline'
    await show({ payments: [paidOnline] })
    expect(screen.getByRole('button', { name: 'Give back' })).toBeDisabled()
  })
})

describe('the notifications', () => {
  it('lead to the pupil for what they owe and their credit: the Billing page shows only one term', async () => {
    const note = (kind: string, refId: string) => ({ id: kind, kind, severity: 'warning', title: kind, body: `${kind} note`, refId, refName: 'Ama' })
    notifications.push(note('fee_owed', 'st1'), note('credit', 'st2'), note('payment_check', 'REF-1'))
    const { default: NotificationPanel } = await import('../../components/layout/NotificationPanel')
    render(React.createElement(NotificationPanel))
    const link = (kind: string) => screen.getByText(`${kind} note`).parentElement!.querySelector('a')!.getAttribute('href')
    expect(link('fee_owed')).toBe('/students/detail?id=st1')
    expect(link('credit')).toBe('/students/detail?id=st2')
    expect(link('payment_check')).toBe('/billing')
  })
})

describe('a pupil’s page', () => {
  async function show() {
    search = 'id=st1'
    const { default: StudentDetail } = await import('../../app/(app)/students/detail/StudentDetail')
    render(React.createElement(StudentDetail))
    await screen.findByText('Total Billed')
  }

  it('shows owed and credit side by side, and where the credit came from', async () => {
    api.getPayments.mockResolvedValue([online])
    await show()
    expect(figure('Total Billed')).toBe('GH₵ 600.00')
    expect(figure('Total Paid')).toBe('GH₵ 580.00') // the payment on no bill too
    expect(figure('Outstanding')).toBe('GH₵ 100.00')
    const credit = screen.getByRole('region', { name: 'Credit' })
    expect(within(credit).getByText('EXAM').closest('a')).toHaveAttribute('href', '/billing/invoice?id=exam')
    expect(credit).toHaveTextContent('RCT-9 · Mobile money · 1 Dec 2026, not on any bill')
  })

  it('uses credit on the oldest unpaid bill unless another is chosen', async () => {
    role = 'accountant'
    const books = bill('books', 2_000, 0, { issuedAt: '2026-05-04', termName: 'Term 3' })
    api.getInvoices.mockResolvedValue([tuition, examFee, books])
    api.payWithCredit.mockResolvedValue({})
    await show()
    fireEvent.click(screen.getByRole('button', { name: 'Use on a bill' }))
    expect(screen.getByLabelText(/^Bill/)).toHaveValue('books')
    expect(screen.getByLabelText(/Amount/)).toHaveValue('20.00')
    expect(screen.getByText('This pays the bill in full, and GH₵ 30.00 of credit is left.')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/^Bill/), { target: { value: 'tuition' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use GH₵ 50.00' }))
    await waitFor(() => expect(api.payWithCredit).toHaveBeenCalledWith('tuition', { id: expect.any(String), amountMinor: 5_000 }))
  })

  it('shows only what is left of a payment that was partly used, and where the rest went', async () => {
    api.getInvoices.mockResolvedValue([tuition])
    api.getPayments.mockResolvedValue([{ ...online, usedOn: [{ invoiceId: 'tuition', invoiceNo: 'TUITION', amountMinor: 1_000 }] }])
    await show()
    expect(screen.getByRole('region', { name: 'Credit' })).toHaveTextContent('GH₵ 20.00')
    expect(screen.getByText('TUITION').parentElement).toHaveTextContent('GH₵ 10.00 used on TUITION')
  })

  it('lets an administrator give back credit that is on no bill, and shows it gone', async () => {
    const givenBack = [{ id: 'g1', amountMinor: 3_000, method: 'cash', givenOn: '2026-12-20', reason: 'Paid twice' }]
    api.getPayments.mockResolvedValueOnce([online]).mockResolvedValue([{ ...online, givenBack }])
    api.getInvoices.mockResolvedValue([tuition])
    api.giveBack.mockResolvedValue(undefined)
    await show()
    const credit = screen.getByRole('region', { name: 'Credit' })
    fireEvent.click(within(credit).getByRole('button', { name: 'Give back' }))
    expect(credit).toHaveTextContent('This payment is on no bill, so no bill changes.')
    fireEvent.change(within(credit).getByLabelText(/Why/), { target: { value: 'Paid twice' } })
    fireEvent.click(within(credit).getByRole('button', { name: 'Record GH₵ 30.00 given back' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Credit' })).toBeNull())
    expect(api.giveBack).toHaveBeenCalledWith('p9', expect.objectContaining({ amountMinor: 3_000, method: 'cash', reason: 'Paid twice' }))
    expect(figure('Outstanding')).toBe('GH₵ 100.00')
    expect(screen.getByText(/given back on 20 Dec 2026 \(cash\)/)).toBeInTheDocument()
  })

  it('gives back credit on a bill from the payment that was too much', async () => {
    const on = (id: string, amountMinor: number, paidAt: string) => ({ ...online, id, receiptNo: `RCT-${id}`, invoiceId: 'exam', amountMinor, paidAt })
    api.getPayments.mockResolvedValue([on('b', 10_000, '2026-12-02'), on('a', 5_000, '2026-12-01')])
    api.giveBack.mockResolvedValue(undefined)
    await show()
    const credit = screen.getByRole('region', { name: 'Credit' })
    expect(credit).toHaveTextContent('Paid over on EXAM by RCT-b')
    fireEvent.click(within(credit).getByRole('button', { name: 'Give back' }))
    expect(credit).toHaveTextContent('This is credit, so EXAM stays paid.')
    fireEvent.change(within(credit).getByLabelText(/Why/), { target: { value: 'Paid twice' } })
    fireEvent.click(within(credit).getByRole('button', { name: 'Record GH₵ 50.00 given back' }))
    await waitFor(() => expect(api.giveBack).toHaveBeenCalledWith('b', expect.objectContaining({ amountMinor: 5_000 })))
  })

  it('says why it could not be recorded, and leaves giving back to administrators', async () => {
    api.getPayments.mockResolvedValue([online])
    api.giveBack.mockRejectedValue(new Error('Only GH₵ 10.00 of this payment is left to give back'))
    await show()
    const credit = screen.getByRole('region', { name: 'Credit' })
    fireEvent.click(within(credit).getByRole('button', { name: 'Give back' }))
    fireEvent.change(within(credit).getByLabelText(/Why/), { target: { value: 'Paid twice' } })
    fireEvent.click(within(credit).getByRole('button', { name: /^Record GH₵/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Only GH₵ 10.00 of this payment is left to give back')
  })

  it('says why undoing did not work, even with no credit left to show', async () => {
    vi.stubGlobal('prompt', () => 'Wrong pupil')
    api.getInvoices.mockResolvedValue([tuition])
    api.getPayments.mockResolvedValue([{ ...online, givenBack: [{ id: 'g1', amountMinor: 3_000, method: 'cash', givenOn: '2026-12-20', reason: 'Paid twice' }] }])
    api.undoGiveBack.mockRejectedValue(new Error('Bill EXAM was cancelled after this'))
    await show()
    expect(screen.queryByRole('region', { name: 'Credit' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Bill EXAM was cancelled after this')
  })

  it('has no give-back button for an accountant', async () => {
    role = 'accountant'
    api.getPayments.mockResolvedValue([online])
    await show()
    expect(screen.queryByRole('button', { name: 'Give back' })).toBeNull()
  })

  it('does not guess when the payments could not be loaded', async () => {
    api.getPayments.mockRejectedValue(new Error('Offline'))
    await show()
    expect(figure('Total Paid')).toBe('—')
    expect(figure('Outstanding')).toBe('GH₵ 100.00')
    expect(screen.queryByRole('region', { name: 'Credit' })).toBeNull()
  })
})
