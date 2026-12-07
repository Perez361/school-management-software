// @vitest-environment jsdom
// Online school fees: the school's payout account in Settings, and taking an
// online payment for a parent from an invoice.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const mockApi = {
  getPayouts: vi.fn(),
  getPayoutBanks: vi.fn(),
  savePayout: vi.fn(),
  getOnlinePrice: vi.fn(),
  startOnlinePayment: vi.fn(),
  checkOnlinePayment: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api: mockApi }))

const mockOpen = vi.fn().mockResolvedValue(undefined)
/** What the panel asked to hear when the payment window finishes. */
let windowFinished: (() => void) | null = null
vi.mock('../../lib/platform', () => ({
  openPaymentPage: mockOpen,
  onPaymentWindowFinished: (fn: () => void) => { windowFinished = fn; return () => { windowFinished = null } },
}))

const pricing = { commissionPercent: 1.5, paystackPercent: 1.95 }

beforeEach(() => {
  vi.clearAllMocks()
  mockApi.getPayoutBanks.mockResolvedValue([{ name: 'MTN Mobile Money', code: 'MTN', type: 'mobile_money' }])
  mockApi.getOnlinePrice.mockImplementation(async (amountMinor: number) => ({
    amountMinor, feeMinor: Math.ceil(amountMinor / 0.9805) + 1 - amountMinor, commissionMinor: Math.round(amountMinor * 0.015),
    chargedMinor: Math.ceil(amountMinor / 0.9805) + 1,
  }))
})

describe('payout account in Settings', () => {
  async function renderSection() {
    const { OnlinePaymentsSection } = await import('../../app/(app)/settings/OnlinePayments')
    render(React.createElement(OnlinePaymentsSection, { sectionStyle: {}, header: (_i: React.ReactNode, title: string) => React.createElement('h2', null, title) }))
  }

  it('asks the school to set up where online payments go, then saves it with Paystack', async () => {
    mockApi.getPayouts.mockResolvedValue({ paymentsEnabled: true, pricing, account: null })
    mockApi.savePayout.mockResolvedValue({ kind: 'mobile_money', bankCode: 'MTN', bankName: 'MTN Mobile Money', accountNumber: '••••••4567', accountName: 'Shalom Academy', isActive: true })
    await renderSection()

    expect(await screen.findByText(/can’t pay fees online until/)).toBeInTheDocument()
    expect(screen.getByText(/Parents pay Paystack’s 1.95% fee/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }))

    const provider = await screen.findByRole('combobox')
    await screen.findByRole('option', { name: 'MTN Mobile Money' })
    fireEvent.change(provider, { target: { value: 'MTN' } })
    fireEvent.change(screen.getByPlaceholderText('e.g. 0241234567'), { target: { value: '024 123 4567' } })
    fireEvent.change(screen.getByPlaceholderText(/Ambassadors/), { target: { value: 'Shalom Academy' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    await screen.findByText(/MTN Mobile Money · ••••••4567/)
    expect(mockApi.savePayout).toHaveBeenCalledWith({ kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241234567', accountName: 'Shalom Academy' })
    expect(screen.getByText(/parents can pay online/)).toBeInTheDocument()
  })

  it('says so when online payment is not switched on for the system', async () => {
    mockApi.getPayouts.mockResolvedValue({ paymentsEnabled: false, pricing, account: null })
    await renderSection()
    expect(await screen.findByText(/not switched on for this system/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Set up' })).toBeDisabled()
  })
})

describe('taking an online payment from an invoice', () => {
  async function renderPanel(onPaid = vi.fn()) {
    const { OnlinePaymentPanel } = await import('../../app/(app)/billing/invoice/OnlinePayment')
    render(React.createElement(OnlinePaymentPanel, { invoiceId: 'inv-1', balanceMinor: 100_000, onPaid, onClose: vi.fn() }))
    return onPaid
  }

  it('shows what the parent pays including Paystack’s fee, opens Paystack, and records the receipt once confirmed', async () => {
    mockApi.startOnlinePayment.mockResolvedValue({ reference: 'FEE-1', authorizationUrl: 'https://checkout.paystack.com/abc', amountMinor: 100_000, feeMinor: 1_990, chargedMinor: 101_990 })
    mockApi.checkOnlinePayment.mockResolvedValueOnce({ status: 'pending', receiptNo: null }).mockResolvedValueOnce({ status: 'success', receiptNo: 'RCT-000042' })
    const onPaid = await renderPanel()

    expect(await screen.findByText(/GH₵ 1,019.90/)).toBeInTheDocument()
    expect(screen.getByText(/GH₵ 19.90 Paystack fee/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Open Paystack to pay/ }))
    expect(await screen.findByText(/Waiting for the parent to pay GH₵ 1,019.90/)).toBeInTheDocument()
    expect(mockApi.startOnlinePayment).toHaveBeenCalledWith({ invoiceId: 'inv-1', amountMinor: 100_000, email: undefined })
    expect(mockOpen).toHaveBeenCalledWith('https://checkout.paystack.com/abc')

    fireEvent.click(screen.getByRole('button', { name: /check now/ }))
    expect(await screen.findByText('Paystack has not confirmed the payment yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /check now/ }))
    expect(await screen.findByText(/Payment received · receipt RCT-000042/)).toBeInTheDocument()
    expect(onPaid).toHaveBeenCalled()
  })

  it('confirms at once when the payment window reaches its last page', async () => {
    mockApi.startOnlinePayment.mockResolvedValue({ reference: 'FEE-2', authorizationUrl: 'https://checkout.paystack.com/xyz', amountMinor: 100_000, feeMinor: 1_990, chargedMinor: 101_990 })
    mockApi.checkOnlinePayment.mockResolvedValue({ status: 'success', receiptNo: 'RCT-000043' })
    await renderPanel()
    await screen.findByText(/GH₵ 1,019.90/)
    fireEvent.click(screen.getByRole('button', { name: /Open Paystack to pay/ }))
    await screen.findByText(/Waiting for the parent/)
    expect(mockApi.checkOnlinePayment).not.toHaveBeenCalled()

    windowFinished?.()
    expect(await screen.findByText(/receipt RCT-000043/)).toBeInTheDocument()
    expect(mockApi.checkOnlinePayment).toHaveBeenCalledWith('FEE-2')
  })

  it('will not take more than is owed', async () => {
    await renderPanel()
    fireEvent.change(screen.getByDisplayValue('1000.00'), { target: { value: '1200' } })
    expect(await screen.findByText(/more than the GH₵ 1,000.00 owed/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Open Paystack to pay/ })).toBeDisabled()
    await waitFor(() => expect(mockApi.startOnlinePayment).not.toHaveBeenCalled())
  })
})
