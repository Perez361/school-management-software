// @vitest-environment jsdom
// Setting up a new school: the password eye button and the welcome screen shown afterwards.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'

vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => React.createElement('a', { href }, children),
}))

const mockPush = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }))

const mockSignUp = vi.fn()
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ signUp: mockSignUp }) }))

const mockBilling = vi.fn()
vi.mock('../../lib/billing', () => ({ useBilling: () => mockBilling() }))

beforeEach(() => {
  vi.clearAllMocks()
  mockBilling.mockReturnValue(null)
  mockSignUp.mockResolvedValue({ user: { id: 'u1' }, school: { id: 's1', code: 'SHACA', name: 'Shalom Academy', status: 'trial' } })
})

async function renderPage() {
  const Page = (await import('../../app/setup/page')).default
  render(React.createElement(Page))
}

function fillIn() {
  const type = (placeholder: string, value: string, index = 0) =>
    fireEvent.change(screen.getAllByPlaceholderText(placeholder)[index], { target: { value } })
  type('e.g. Ambassadors Christian School', 'Shalom Academy')
  type('e.g. ACS', 'shaca')
  type('e.g. John Mensah', 'Ama Mensah')
  type('you@yourschool.com', 'ama@example.com')
  type('••••••••', 'long enough 1', 0)
  type('••••••••', 'long enough 1', 1)
}

describe('Set up a new school', () => {
  it('shows and hides the password with one eye button', async () => {
    await renderPage()
    const [password] = screen.getAllByPlaceholderText('••••••••')
    expect(password).toHaveAttribute('type', 'password')
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }))
    expect(password).toHaveAttribute('type', 'text')
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }))
    expect(password).toHaveAttribute('type', 'password')
    expect(screen.getAllByRole('button', { name: /password/ })).toHaveLength(1)
  })

  it('shows the school code and next steps once the school is created, then opens the dashboard', async () => {
    mockBilling.mockReturnValue({ plan: { isTrial: true }, endsAt: '2027-01-06T10:00:00.000Z' })
    await renderPage()
    fillIn()
    fireEvent.click(screen.getByRole('button', { name: 'Create School & Start' }))

    expect(await screen.findByText('Shalom Academy is ready')).toBeInTheDocument()
    expect(mockSignUp).toHaveBeenCalledWith({
      school: { name: 'Shalom Academy', code: 'SHACA', phone: undefined },
      admin: { name: 'Ama Mensah', email: 'ama@example.com', password: 'long enough 1' },
    })
    expect(screen.getByText('SHACA')).toBeInTheDocument()
    expect(screen.getByText('6 Jan 2027')).toBeInTheDocument()
    expect(screen.getByText('What to do next')).toBeInTheDocument()
    expect(mockPush).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: 'Go to the dashboard' }))
    expect(mockPush).toHaveBeenCalledWith('/dashboard')
  })

  it('stays on the form and explains the problem when sign-up fails', async () => {
    mockSignUp.mockRejectedValue(new Error('That school code is already taken.'))
    await renderPage()
    fillIn()
    fireEvent.click(screen.getByRole('button', { name: 'Create School & Start' }))
    expect(await screen.findByText('That school code is already taken.')).toBeInTheDocument()
    expect(screen.queryByText(/is ready/)).not.toBeInTheDocument()
  })
})
