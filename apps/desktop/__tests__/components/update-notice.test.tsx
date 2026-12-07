// @vitest-environment jsdom
// The desktop app telling people a new version is ready, and Settings → App Updates.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import React from 'react'

const mockCheck = vi.fn()
const mockInstall = vi.fn()
vi.mock('../../lib/updates', () => ({ checkForUpdate: mockCheck, installUpdate: mockInstall }))

const update = { rid: 1, version: '0.2.0', currentVersion: '0.1.0', date: null, body: 'Faster report cards' }

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
})

describe('update banner', () => {
  it('appears when a newer version is ready and installs it', async () => {
    vi.useFakeTimers()
    mockCheck.mockResolvedValue(update)
    mockInstall.mockResolvedValue(undefined)
    const { UpdateNotice } = await import('../../components/layout/UpdateNotice')
    render(React.createElement(UpdateNotice))
    expect(screen.queryByText(/Version 0.2.0/)).not.toBeInTheDocument()

    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(screen.getByText(/Version 0.2.0 of the app is ready: Faster report cards/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Install and restart/ }))
    expect(mockInstall).toHaveBeenCalledWith(update, expect.any(Function))
  })

  it('stays hidden when this build can’t update itself', async () => {
    vi.useFakeTimers()
    mockCheck.mockResolvedValue('unavailable')
    const { UpdateNotice } = await import('../../components/layout/UpdateNotice')
    const { container } = render(React.createElement(UpdateNotice))
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000) })
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Settings → App Updates', () => {
  async function renderSection() {
    const { UpdatesSection } = await import('../../components/layout/UpdateNotice')
    render(React.createElement(UpdatesSection, { sectionStyle: {}, header: (_i: React.ReactNode, title: string) => React.createElement('h2', null, title) }))
  }

  it('says when this is the latest version', async () => {
    mockCheck.mockResolvedValue(null)
    await renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('This is the latest version.')).toBeInTheDocument()
  })

  it('explains a copy that wasn’t installed from a release', async () => {
    mockCheck.mockResolvedValue('unavailable')
    await renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText(/can’t update itself/)).toBeInTheDocument()
  })

  it('offers a newer version with its notes', async () => {
    mockCheck.mockResolvedValue(update)
    await renderSection()
    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }))
    expect(await screen.findByText('Version 0.2.0 is ready.')).toBeInTheDocument()
    expect(screen.getByText('Faster report cards')).toBeInTheDocument()
  })
})
