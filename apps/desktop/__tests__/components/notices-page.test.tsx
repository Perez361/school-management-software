// @vitest-environment jsdom
// Sending notices to parents from the desktop.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const mockApi = { getNotices: vi.fn(), getClasses: vi.fn(), sendNotice: vi.fn() }
vi.mock('../../lib/api', () => ({ api: mockApi }))
vi.mock('../../components/RoleGuard', () => ({ default: ({ children }: { children: React.ReactNode }) => children }))

beforeEach(() => {
  vi.clearAllMocks()
  mockApi.getNotices.mockResolvedValue([])
  mockApi.getClasses.mockResolvedValue([{ id: 'c1', name: 'Primary 3' }])
})

async function renderPage() {
  const Page = (await import('../../app/(app)/notices/page')).default
  render(React.createElement(Page))
  await screen.findByRole('option', { name: 'Parents of Primary 3' })
}

describe('notices to parents', () => {
  it('sends a PTA notice to one class and says how many were reached', async () => {
    mockApi.sendNotice.mockResolvedValue({ id: 'n1', kind: 'pta', pushSent: 14, smsSent: 0, smsFailed: 0, parentsReached: 21, smsAvailable: true })
    await renderPage()
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'pta' } })
    fireEvent.change(screen.getAllByRole('combobox')[1], { target: { value: 'c1' } })
    fireEvent.change(screen.getByPlaceholderText(/PTA meeting on Saturday/), { target: { value: 'PTA meeting' } })
    fireEvent.change(screen.getByPlaceholderText(/What parents need to know/), { target: { value: 'Saturday 10am in the hall.' } })
    fireEvent.click(screen.getByRole('button', { name: /Send notice/ }))

    expect(await screen.findByText(/Sent to the parents of 21 students\. 14 phones notified/)).toBeInTheDocument()
    expect(mockApi.sendNotice).toHaveBeenCalledWith({ kind: 'pta', title: 'PTA meeting', body: 'Saturday 10am in the hall.', classId: 'c1' })
  })

  it('asks before sending an emergency, and reports the SMS sent', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    mockApi.sendNotice.mockResolvedValue({ id: 'n2', kind: 'emergency', pushSent: 30, smsSent: 180, smsFailed: 2, parentsReached: 226, smsAvailable: true })
    await renderPage()
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'emergency' } })
    expect(screen.getByText(/Also sent by SMS/)).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/School closes early/), { target: { value: 'School closed today' } })
    fireEvent.change(screen.getByPlaceholderText(/What parents need to know/), { target: { value: 'Flooding. Stay home.' } })
    fireEvent.click(screen.getByRole('button', { name: /Send emergency/ }))

    expect(await screen.findByText(/SMS sent to 180 numbers \(2 failed\)/)).toBeInTheDocument()
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/EMERGENCY to every parent in the school/))
  })

  it('needs a title and a message', async () => {
    await renderPage()
    fireEvent.click(screen.getByRole('button', { name: /Send notice/ }))
    expect(await screen.findByText('Write a title and the message.')).toBeInTheDocument()
    await waitFor(() => expect(mockApi.sendNotice).not.toHaveBeenCalled())
  })
})
