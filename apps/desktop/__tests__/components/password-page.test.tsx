// @vitest-environment jsdom
// The screen where someone changes their own password.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import React from 'react'
import { ApiError } from '../../lib/http'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const changePassword = vi.fn()
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ changePassword }) }))
const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
const sync = { pending: [], reviews: [], pushing: false, lastSyncAt: null, connection: 'online', readOnly: false }
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ ...sync }) }))

beforeEach(() => { vi.resetAllMocks(); sync.connection = 'online' })

async function open() {
  const { default: PasswordPage } = await import('../../app/(app)/password/page')
  render(<PasswordPage />)
}

const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}\\*`)) as HTMLInputElement
function type(current: string, next: string, again = next) {
  for (const [label, value] of [['Current Password', current], ['New Password', next], ['New Password Again', again]]) fireEvent.change(field(label), { target: { value } })
}
const press = (name = 'Change Password') => fireEvent.click(screen.getByRole('button', { name }))

describe('changing your own password', () => {
  it('sends it once it is right, and says that this computer stays signed in', async () => {
    await open()
    type('the-old-one', 'the-new-one', 'the-new-on')
    press()
    expect(await screen.findByText('This is not the same as the new password')).toBeInTheDocument()
    expect(changePassword).not.toHaveBeenCalled()

    type('the-old-one', 'the-new-one')
    press()
    expect(await screen.findByRole('status')).toHaveTextContent(/Your password has been changed.*stay signed in on this computer/)
    expect(changePassword.mock.calls).toEqual([['the-old-one', 'the-new-one']])
    expect(screen.queryByLabelText(/Password/)).toBeNull()
  })

  it('says when the current password is wrong, and lets them type it again', async () => {
    await open()
    changePassword.mockRejectedValueOnce(new ApiError(400, 'validation', 'Your current password is not correct'))
    type('a-wrong-one', 'the-new-one')
    press()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your current password is not correct')
    type('the-old-one', 'the-new-one')
    press()
    expect(await screen.findByRole('status')).toBeInTheDocument()
  })

  it('sends the same again when the answer got lost', async () => {
    await open()
    changePassword.mockRejectedValueOnce(new ApiError(0, 'offline', 'Cannot reach the server.'))
    type('the-old-one', 'the-new-one')
    press()
    expect(await screen.findByRole('alert')).toHaveTextContent(/may or may not have been saved/)
    expect(field('New Password').closest('fieldset')).toBeDisabled()
    press('Try again')
    expect(await screen.findByRole('status')).toBeInTheDocument()
    expect(changePassword.mock.calls).toEqual([['the-old-one', 'the-new-one'], ['the-old-one', 'the-new-one']])
  })

  it('hides what is typed until asked to show it, one field at a time', async () => {
    await open()
    const types = () => ['Current Password', 'New Password', 'New Password Again'].map((label) => field(label).type)
    expect(types()).toEqual(['password', 'password', 'password'])
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Show password' })[1]) })
    expect(types()).toEqual(['password', 'text', 'password'])
  })

  it('waits for a connection', async () => {
    sync.connection = 'offline'
    await open()
    expect(screen.getByRole('button', { name: 'Change Password' })).toBeDisabled()
    expect(screen.getByText('Saving this needs a connection.')).toBeInTheDocument()
  })
})
