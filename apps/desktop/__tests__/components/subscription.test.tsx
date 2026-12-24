// @vitest-environment jsdom
// The Subscription page, the subscription banners and the lock screen.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import React from 'react'

vi.mock('next/link', () => ({
  default: ({ href, children, style }: { href: string; children: React.ReactNode; style?: React.CSSProperties }) =>
    React.createElement('a', { href, style }, children),
}))

const mockCan = vi.fn().mockReturnValue(true)
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ can: mockCan }) }))

const mockOpen = vi.fn().mockResolvedValue(undefined)
vi.mock('../../lib/platform', () => ({ openPaymentPage: mockOpen, onPaymentWindowFinished: () => () => {} }))

const mockRequest = vi.fn()
vi.mock('../../lib/http', () => ({
  request: mockRequest,
  currentSession: () => ({ user: { id: 'u1' }, school: { id: 's1' } }),
  onSessionChange: () => () => {},
  onSubscriptionProblem: () => () => {},
}))

const DAY = 86_400_000
const inDays = (n: number) => new Date(Date.now() + n * DAY - 60_000).toISOString()

const TRIAL = { id: 'trial', code: 'trial', name: 'Free trial', isTrial: true, priceMinor: 0, currency: 'GHS', billingInterval: 'monthly', seatLimit: 10, deviceLimit: 3, studentLimit: null }
const BASIC = { id: 'p1', code: 'basic', name: 'Basic', priceMinor: 45_000, currency: 'GHS', billingInterval: 'termly', seatLimit: 5, deviceLimit: 2, studentLimit: 300 }

function summary(overrides: Record<string, unknown> = {}) {
  return {
    access: 'full', endsAt: inDays(20), lockedFrom: inDays(34), plan: TRIAL,
    usage: { seats: 3, devices: 1, students: 120 }, paymentsEnabled: true, ...overrides,
  }
}

let billing: ReturnType<typeof summary>
let checkResult: { status: string; billing: ReturnType<typeof summary> }

beforeEach(async () => {
  vi.clearAllMocks()
  mockCan.mockReturnValue(true)
  billing = summary()
  checkResult = { status: 'pending', billing }
  mockRequest.mockImplementation((method: string, path: string) => {
    if (path === '/billing') return Promise.resolve(billing)
    if (path === '/billing/plans') return Promise.resolve([BASIC])
    if (path === '/billing/payments') return Promise.resolve([])
    if (path === '/billing/checkout') return Promise.resolve({ reference: 'SUB-ACS-1', authorizationUrl: 'https://checkout.paystack.com/abc123' })
    if (path.startsWith('/billing/payments/') && path.endsWith('/check')) return Promise.resolve(checkResult)
    return Promise.reject(new Error(`unexpected ${method} ${path}`))
  })
  const { setBilling } = await import('../../lib/billing')
  setBilling(null)
})

describe('Subscription page', () => {
  async function renderPage() {
    const Page = (await import('../../app/(app)/subscription/page')).default
    render(React.createElement(Page))
    await screen.findByText('Free trial')
  }

  it('shows the trial, what is used, and the plans for sale', async () => {
    await renderPage()
    expect(screen.getByText(/Ends on .* \(20 days left\)/)).toBeInTheDocument()
    expect(screen.getByText('3 of 10')).toBeInTheDocument()
    expect(screen.getByText('120 · no limit')).toBeInTheDocument()
    expect(await screen.findByText('Basic')).toBeInTheDocument()
    expect(screen.getByText(/per term \(4 months\)/)).toBeInTheDocument()
    expect(screen.getByText('300 active students')).toBeInTheDocument()
  })

  it('pays through Paystack in the browser and shows the renewed plan once confirmed', async () => {
    await renderPage()
    fireEvent.click(await screen.findByRole('button', { name: /^Pay GH₵/ }))
    await screen.findByText('Waiting for your payment')
    expect(mockRequest).toHaveBeenCalledWith('POST', '/billing/checkout', { planId: 'p1' })
    expect(mockOpen).toHaveBeenCalledWith('https://checkout.paystack.com/abc123')

    // Not confirmed yet.
    fireEvent.click(screen.getByRole('button', { name: /check now/ }))
    expect(await screen.findByText(/has not confirmed the payment yet/)).toBeInTheDocument()

    checkResult = { status: 'success', billing: summary({ plan: { ...BASIC, isTrial: false }, endsAt: inDays(140) }) }
    fireEvent.click(screen.getByRole('button', { name: /check now/ }))
    expect(await screen.findByText(/Payment received/)).toBeInTheDocument()
    expect(screen.getByText('Active')).toBeInTheDocument()
    expect(screen.queryByText('Waiting for your payment')).not.toBeInTheDocument()
    expect(mockRequest).toHaveBeenCalledWith('POST', '/billing/payments/SUB-ACS-1/check')
  })

  it('explains when online payment is not set up', async () => {
    billing = summary({ paymentsEnabled: false })
    await renderPage()
    expect(screen.getByText(/Online payment is not set up yet/)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: /^Pay GH₵/ })).toBeDisabled()
  })

  it('warns that a smaller plan will not fit what the school already uses', async () => {
    billing = summary({ usage: { seats: 8, devices: 1, students: 120 } })
    await renderPage()
    expect(await screen.findByText(/using more than this plan allows/)).toBeInTheDocument()
  })
})

describe('subscription banners', () => {
  async function renderNotice(b: ReturnType<typeof summary>) {
    const { SubscriptionNotice } = await import('../../components/layout/SubscriptionNotice')
    return render(React.createElement(SubscriptionNotice, { billing: b as never }))
  }

  it('says nothing while more than a week is left', async () => {
    const { container } = await renderNotice(summary())
    expect(container).toBeEmptyDOMElement()
  })

  it('reminds admins a few days before the trial ends', async () => {
    await renderNotice(summary({ endsAt: inDays(3) }))
    expect(screen.getByText(/free trial ends in 3 days/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Choose a plan' })).toHaveAttribute('href', '/subscription')
  })

  it('tells everyone changes are paused after the subscription ends', async () => {
    mockCan.mockReturnValue(false)
    await renderNotice(summary({ access: 'read_only', endsAt: inDays(-2), plan: { ...BASIC, isTrial: false } }))
    expect(screen.getByRole('alert')).toHaveTextContent(/changes are paused/)
    expect(screen.getByText('Ask your administrator to renew.')).toBeInTheDocument()
  })

  it('covers every page with the lock screen except those that still work', async () => {
    const { coveredByLock } = await import('../../components/layout/SubscriptionNotice')
    const locked = summary({ access: 'locked', endsAt: inDays(-20) })
    expect(coveredByLock(locked as never, '/dashboard/')).toBe(true)
    expect(coveredByLock(locked as never, '/subscription/')).toBe(false)
    expect(coveredByLock(locked as never, '/subscription')).toBe(false)
    expect(coveredByLock(locked as never, '/password/')).toBe(false)
    expect(coveredByLock(summary({ access: 'suspended' }) as never, '/subscription/')).toBe(true)
    expect(coveredByLock(summary({ access: 'read_only' }) as never, '/dashboard/')).toBe(false)
    expect(coveredByLock(null, '/dashboard/')).toBe(false)
  })

  it('shows staff a lock screen once the account is locked', async () => {
    mockCan.mockReturnValue(false)
    const { LockedScreen } = await import('../../components/layout/SubscriptionNotice')
    render(React.createElement(LockedScreen, { billing: summary({ access: 'locked', endsAt: inDays(-20) }) as never }))
    expect(screen.getByText('The school’s account is locked')).toBeInTheDocument()
    expect(screen.getByText(/Nothing has been deleted/)).toBeInTheDocument()
    expect(screen.getByText('Ask your administrator to renew it.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument())
  })
})
