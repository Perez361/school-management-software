// @vitest-environment jsdom
// Reports built in the background: requesting, watching progress, downloading,
// and publishing a term's results.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'

const mockApi = {
  getReportJobs: vi.fn(),
  requestReport: vi.fn(),
  downloadReport: vi.fn(),
  getResultsPublication: vi.fn(),
  publishResults: vi.fn(),
  unpublishResults: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api: mockApi }))

const mockCan = vi.fn()
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ can: mockCan }) }))
vi.mock('../../lib/terms', () => ({
  useSelectedTerm: () => ['term-1', () => {}],
  TermSelect: () => React.createElement('select', { 'aria-label': 'Term' }, React.createElement('option', null, 'Term 1')),
}))

const classes = [{ id: 'c1', name: 'JHS 1' }] as never
const job = (over: Record<string, unknown> = {}) => ({
  id: 'j1', kind: 'report_cards', status: 'done', termId: 'term-1', termName: 'Term 1', classId: null, className: null,
  progress: 230, total: 230, fileName: 'Report cards - All classes - Term 1 2026-2027.pdf', fileSize: 900_000, error: null,
  createdAt: '2026-12-07T10:00:00Z', finishedAt: '2026-12-07T10:01:00Z', ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mockCan.mockImplementation((f: string) => f !== 'settings')
  mockApi.getReportJobs.mockResolvedValue([])
  mockApi.getResultsPublication.mockResolvedValue({ termId: 'term-1', publishedAt: null, reportCards: 0, changedMarks: 0, job: null })
})

async function renderIt() {
  const BulkReports = (await import('../../app/(app)/reports/BulkReports')).default
  render(React.createElement(BulkReports, { classes }))
}

describe('background reports', () => {
  it('requests report cards for the whole school and downloads them when ready', async () => {
    mockApi.requestReport.mockResolvedValue(job({ status: 'queued' }))
    mockApi.getReportJobs.mockResolvedValueOnce([]).mockResolvedValue([job()])
    await renderIt()

    fireEvent.click(screen.getByRole('button', { name: 'Build PDF' }))
    await waitFor(() => expect(mockApi.requestReport).toHaveBeenCalledWith({ kind: 'report_cards', termId: 'term-1', classId: null }))
    expect(await screen.findByText(/Report cards · All classes · Term 1/)).toBeInTheDocument()
    expect(screen.getByText(/Ready · 230/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /Download/ }))
    await waitFor(() => expect(mockApi.downloadReport).toHaveBeenCalledWith(expect.objectContaining({ id: 'j1' })))
  })

  it('shows progress while building and why a job failed', async () => {
    mockApi.getReportJobs.mockResolvedValue([
      job({ id: 'a', status: 'running', progress: 40, total: 230 }),
      job({ id: 'b', kind: 'fee_statements', status: 'failed', error: 'There are no invoices for this term yet.', className: 'JHS 1' }),
    ])
    await renderIt()
    expect(await screen.findByText(/Building · 40 of 230/)).toBeInTheDocument()
    expect(screen.getByText('There are no invoices for this term yet.')).toBeInTheDocument()
  })

  it('offers fee statements only to staff with billing access, and publishing only to administrators', async () => {
    mockCan.mockImplementation((f: string) => f === 'reports')
    await renderIt()
    expect(screen.queryByRole('option', { name: 'Fee statements' })).not.toBeInTheDocument()
    expect(screen.queryByText('Publish results to parents')).not.toBeInTheDocument()
  })

  it('lets an administrator publish a term’s results', async () => {
    mockCan.mockReturnValue(true)
    mockApi.publishResults.mockResolvedValue(job({ kind: 'publish_report_cards', status: 'queued' }))
    mockApi.getResultsPublication
      .mockResolvedValueOnce({ termId: 'term-1', publishedAt: null, reportCards: 0, changedMarks: 0, job: null })
      .mockResolvedValue({ termId: 'term-1', publishedAt: '2026-12-07T10:00:00Z', reportCards: 226, changedMarks: 0, job: { id: 'p', status: 'done', progress: 226, total: 226, error: null, createdAt: '', finishedAt: '' } })
    await renderIt()

    fireEvent.click(await screen.findByRole('button', { name: 'Publish results' }))
    expect(await screen.findByText(/226 report cards/)).toBeInTheDocument()
    expect(mockApi.publishResults).toHaveBeenCalledWith('term-1')
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeInTheDocument()
    expect(screen.queryByText(/changed since then/)).not.toBeInTheDocument()
  })

  it('says when parents have older marks than the school, until it is published again', async () => {
    mockCan.mockReturnValue(true)
    const publication = (changedMarks: number) => ({ termId: 'term-1', publishedAt: '2026-12-07T10:00:00Z', reportCards: 226, changedMarks, job: null })
    mockApi.getResultsPublication.mockResolvedValueOnce(publication(3)).mockResolvedValue(publication(0))
    mockApi.publishResults.mockResolvedValue(job({ kind: 'publish_report_cards', status: 'queued' }))
    await renderIt()
    expect(await screen.findByText(/3 marks have changed since then/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /Publish again/ }))
    await waitFor(() => expect(screen.queryByText(/changed since then/)).not.toBeInTheDocument())
  })
})
