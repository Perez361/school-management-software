// @vitest-environment jsdom
// Choosing which version stays when two people changed the same thing, and
// what the forms send and show around it. The rules are in saving.test.ts.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import type { Parent } from '../../lib/api'
import type { Review, Saved } from '../../lib/offline/outbox'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getSubjects: vi.fn(), getStudents: vi.fn(), getParents: vi.fn(), getCAScores: vi.fn(), getResults: vi.fn(),
  saveResults: vi.fn(), getAttendance: vi.fn(), saveAttendance: vi.fn(), updateParent: vi.fn(), getStudent: vi.fn(), getPayments: vi.fn(), getInvoices: vi.fn(), getInvoice: vi.fn(), getInvoiceTotals: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api, refreshOfflineCopy: vi.fn() }))
const push = vi.fn()
const replace = vi.fn()
const router = { push, replace }
let search = ''
vi.mock('next/navigation', () => ({ useRouter: () => router, usePathname: () => '/students/', useSearchParams: () => new URLSearchParams(search) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
vi.mock('../../lib/auth-context', () => {
  const auth = { can: () => true, user: { role: 'admin' }, school: { name: 'Test School' } }
  return { useAuth: () => auth }
})
vi.mock('../../lib/terms', () => ({ useSelectedTerm: () => ['t1', vi.fn()], TermSelect: () => null }))

let ask: (review: Review) => Promise<Saved | null>
const decide = vi.fn()
vi.mock('../../lib/offline/outbox', async (original) => ({
  ...await original<object>(), decide,
  onConflict: (fn: typeof ask) => { ask = fn; return () => {} },
}))
let reviews: Review[] = []
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ pending: [], reviews, pushing: false, lastSyncAt: null, connection: 'online', readOnly: false }) }))

const KOFI = { id: 'st1', name: 'Kofi', studentNo: 'ACS-1' }
const ESI = { id: 'st2', name: 'Esi', studentNo: 'ACS-2' }
const conflict = (conflicts: Review['conflicts'], opId = 'o1'): Review => ({
  opId, type: 'student.update', payload: { id: 'st1' }, label: 'Edit student · Kofi', madeAt: '2026-09-08T10:00:00.000Z',
  userId: 'u1', schoolId: 's1', status: 'conflict', conflicts, receivedAt: '2026-09-08T10:00:01.000Z',
})

beforeEach(() => {
  vi.clearAllMocks()
  search = ''; reviews = []
  api.getClasses.mockResolvedValue([{ id: 'c1', name: 'Basic 7' }, { id: 'c2', name: 'Basic 8' }])
  api.getSubjects.mockResolvedValue([{ id: 'm', name: 'Maths', code: 'MA' }, { id: 'e', name: 'English', code: 'EN' }])
  api.getStudents.mockResolvedValue([KOFI, ESI])
  api.getCAScores.mockResolvedValue([])
  api.getResults.mockResolvedValue([])
})

describe('choosing which version stays', () => {
  async function shown(review: Review) {
    const { default: OfflineSupport } = await import('../../components/layout/OfflineSupport')
    render(React.createElement(OfflineSupport))
    let answer!: Promise<Saved | null>
    act(() => { answer = ask(review) })
    return { answer, dialog: await screen.findByRole('dialog', { name: 'Someone else changed this too' }) }
  }
  const moved = conflict([{ field: 'classId', before: 'c0', server: 'c2', mine: 'c1' }, { field: 'phone', before: '020', server: null, mine: '023' }])

  it('shows both versions in words, and saves once every part is chosen', async () => {
    const saved: Saved = { status: 'saved', theirs: [] }
    decide.mockResolvedValue(saved)
    const { answer, dialog } = await shown(moved)
    const part = (name: string) => within(within(dialog).getByRole('group', { name }))
    await waitFor(() => expect(part('Class').getByRole('radio', { name: /Keep theirs/ }).closest('label')).toHaveTextContent('Basic 8'))
    expect(part('Class').getByRole('radio', { name: /Use mine/ }).closest('label')).toHaveTextContent('Basic 7')
    expect(part('Phone').getByRole('radio', { name: /Keep theirs/ }).closest('label')).toHaveTextContent('empty')

    const save = within(dialog).getByRole('button', { name: 'Save choices' })
    fireEvent.click(part('Class').getByRole('radio', { name: /Keep theirs/ }))
    expect(save).toBeDisabled()
    fireEvent.click(part('Phone').getByRole('radio', { name: /Use mine/ }))
    fireEvent.click(save)
    expect(await answer).toBe(saved)
    expect(decide).toHaveBeenCalledWith(moved, new Set(['phone']))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('has a shortcut for all of one side, and keeps the choice open when saving it goes wrong', async () => {
    decide.mockRejectedValueOnce(new Error('Phone is not valid')).mockResolvedValueOnce({ status: 'saved', theirs: [] })
    const { answer, dialog } = await shown(moved)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use all mine' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save choices' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Phone is not valid')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep all theirs' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save choices' }))
    await answer
    expect(decide.mock.calls.map(([, mine]) => [...mine as Set<string>])).toEqual([['classId', 'phone'], []])
  })

  it('leaves it for later with the button or Escape, and only then says that it needs review', async () => {
    reviews = [moved]
    const { answer, dialog } = await shown(moved)
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Decide later' }))
    expect(await answer).toBeNull()
    expect(await screen.findByRole('status')).toHaveTextContent('Needs review: Edit student · Kofi (someone else changed the same thing)')
    let second!: Promise<Saved | null>
    act(() => { second = ask(conflict(moved.conflicts, 'o2')) })
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
    expect(await second).toBeNull()
    expect(decide).not.toHaveBeenCalled()
  })

  it('asks about a newer change first when a choice meets one', async () => {
    const { dialog } = await shown(moved)
    act(() => { void ask(conflict([{ field: 'phone', server: '029', mine: '023' }], 'o2')) })
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(screen.getByRole('dialog')).toHaveTextContent('029')
    expect(screen.getByRole('dialog')).not.toBe(dialog)
    fireEvent.click(screen.getByRole('button', { name: 'Decide later' }))
    await waitFor(() => expect(screen.getByRole('dialog')).toBe(dialog))
  })
})

describe('the changes screen', () => {
  async function open(...shown: Review[]) {
    reviews = shown
    const { default: Page } = await import('../../app/(app)/sync/page')
    render(React.createElement(Page))
  }

  it('saves the choice for a conflict that was left for later', async () => {
    const left = conflict([{ field: 'phone', before: '020', server: '022', mine: '023' }])
    decide.mockResolvedValue({ status: 'saved', theirs: [] })
    await open(left)
    fireEvent.click(await screen.findByRole('radio', { name: /Use mine/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save choice' }))
    await waitFor(() => expect(decide).toHaveBeenCalledWith(left, new Set(['phone'])))
    expect(screen.queryByRole('button', { name: 'Decide later' })).toBeNull()
  })

  it('names the pupils for whom a later register stays, and those left out', async () => {
    await open({ ...conflict(undefined), status: 'partial', label: 'Attendance · 2026-09-08', keptLater: ['st1'], leftOut: [{ studentId: 'st2', name: 'Esi', reason: 'moved', className: 'Basic 8' }] })
    expect(await screen.findByText(/again later for Kofi: that later mark stays/)).toBeInTheDocument()
    expect(screen.getByText(/Not saved for Esi \(now in Basic 8\)/)).toBeInTheDocument()
  })
})

describe('exam records', () => {
  const pick = (from: RegExp, value: string) => fireEvent.change(screen.getByRole('option', { name: from }).closest('select')!, { target: { value } })
  const boxes = () => screen.getAllByPlaceholderText('0 – 100') as HTMLInputElement[]
  const usable = () => waitFor(() => expect(boxes().every((b) => !b.disabled)).toBe(true))
  const marks = () => screen.getAllByPlaceholderText('0 – 100').map((i) => (i as HTMLInputElement).value)
  async function open() {
    const { default: Page } = await import('../../app/(app)/exam-records/page')
    render(React.createElement(Page))
    await screen.findByRole('option', { name: 'Basic 7' })
    pick(/Basic 7/, 'c1'); pick(/Maths/, 'm')
  }

  it('says what the sheet showed, and shows the other score where that one stays', async () => {
    api.getResults.mockResolvedValue([{ studentId: 'st1', ca: 0, exam: 70 }, { studentId: 'st2', ca: 0, exam: 60 }])
    api.saveResults.mockResolvedValueOnce([{ studentId: 'st2', base: { exam: 60 }, server: { exam: 65 }, mine: { exam: 66 } }]).mockResolvedValue([])
    await open()
    await waitFor(() => expect(marks()).toEqual(['70', '60']))
    const [kofi, esi] = screen.getAllByPlaceholderText('0 – 100')
    fireEvent.change(kofi, { target: { value: '80' } }); fireEvent.change(esi, { target: { value: '66' } })
    fireEvent.click(screen.getByRole('button', { name: /Save 2 Records/ }))
    await waitFor(() => expect(marks()).toEqual(['80', '65']))
    expect(api.saveResults.mock.calls[0][0].entries).toEqual([
      { studentId: 'st1', exam: 80, base: { exam: 70 } }, { studentId: 'st2', exam: 66, base: { exam: 60 } },
    ])
    // The next correction is compared with what is saved now.
    await waitFor(() => expect(screen.getByRole('button', { name: /Save 2 Records/ })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: /Save 2 Records/ }))
    await waitFor(() => expect(api.saveResults).toHaveBeenCalledTimes(2))
    expect(api.saveResults.mock.calls[1][0].entries.map((e: { base: object }) => e.base)).toEqual([{ exam: 80 }, { exam: 65 }])
  })

  it('keeps what was typed for everyone else when a pupil turns out to have moved', async () => {
    const { ApiError } = await vi.importActual<typeof import('../../lib/http')>('../../lib/http')
    api.saveResults.mockRejectedValueOnce(new ApiError(400, 'bad_request', 'Some students are not in this class: Kofi (now in Basic 8)', {
      leftOut: [{ studentId: 'st1', name: 'Kofi', reason: 'moved', className: 'Basic 8' }],
    })).mockResolvedValue([])
    await open()
    await usable()
    boxes().forEach((box, i) => fireEvent.change(box, { target: { value: ['80', '66'][i] } }))
    fireEvent.click(screen.getByRole('button', { name: /Save 2 Records/ }))
    expect(await screen.findByText(/save again for everyone else/)).toBeInTheDocument()
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(marks()).toEqual(['66'])
    fireEvent.click(screen.getByRole('button', { name: /Save 1 Record/ }))
    await waitFor(() => expect(api.saveResults).toHaveBeenCalledTimes(2))
    expect(api.saveResults.mock.calls[1][0].entries).toEqual([{ studentId: 'st2', exam: 66, base: null }])
  })

  it('waits for the scores that are there already before any can be typed, and counts a pupil with only a CA as absent', async () => {
    let arrive!: (rows: object[]) => void
    api.getResults.mockReturnValue(new Promise((resolve) => { arrive = resolve }))
    api.getCAScores.mockResolvedValue([{ studentId: 'st2', caTotal: 30 }])
    api.saveResults.mockResolvedValue([])
    await open()
    await screen.findByText('Loading scores…')
    expect(boxes().every((b) => b.disabled)).toBe(true)
    await act(async () => arrive([{ studentId: 'st1', ca: 0, exam: 70 }]))
    await usable()
    expect(marks()).toEqual(['70', ''])
    fireEvent.click(screen.getByRole('button', { name: /Save 2 Records/ }))
    await waitFor(() => expect(api.saveResults.mock.calls[0]?.[0].entries).toEqual([
      { studentId: 'st1', exam: 70, base: { exam: 70 } }, { studentId: 'st2', exam: 0, base: null },
    ]))
  })

  it('never leaves one subject’s scores on the sheet of another', async () => {
    api.getResults.mockImplementation(async ({ subjectId }: { subjectId: string }) => {
      if (subjectId === 'm') return [{ studentId: 'st1', ca: 0, exam: 70 }]
      throw new Error('You are offline')
    })
    await open()
    await waitFor(() => expect(marks()).toEqual(['70', '']))
    pick(/English/, 'e')
    await waitFor(() => expect(marks()).toEqual(['', '']))
  })
})

describe('taking attendance', () => {
  it('does not leave one day’s marks on the register of another that could not be loaded', async () => {
    api.getAttendance.mockResolvedValueOnce([{ studentId: 'st1', studentName: 'Kofi', studentNo: 'ACS-1', id: 'a1', status: 'late' }]).mockRejectedValue(new Error('Cannot reach the server'))
    const { default: Page } = await import('../../app/(app)/attendance/page')
    const { container } = render(React.createElement(Page))
    fireEvent.change((await screen.findByRole('option', { name: 'Basic 7' })).closest('select')!, { target: { value: 'c1' } })
    await screen.findByText('Kofi')
    fireEvent.change(container.querySelector('input[type=date]')!, { target: { value: '2026-09-07' } })
    expect(await screen.findByText('Cannot reach the server')).toBeInTheDocument()
    expect(screen.queryByText('Kofi')).toBeNull()
    expect(screen.queryByRole('button', { name: /Save Attendance/ })).toBeNull()
  })

  it('shows the day chosen last, also when an earlier one answers after it', async () => {
    const row = (status: string) => [{ studentId: 'st1', studentName: 'Kofi', studentNo: 'ACS-1', id: 'a1', status }]
    let slow!: (rows: object[]) => void
    api.getAttendance.mockReturnValueOnce(new Promise((resolve) => { slow = resolve })).mockResolvedValue(row('late'))
    api.saveAttendance.mockResolvedValue(undefined)
    const { default: Page } = await import('../../app/(app)/attendance/page')
    const { container } = render(React.createElement(Page))
    fireEvent.change((await screen.findByRole('option', { name: 'Basic 7' })).closest('select')!, { target: { value: 'c1' } })
    fireEvent.change(container.querySelector('input[type=date]')!, { target: { value: '2026-09-07' } })
    await screen.findByText('Kofi')
    await act(async () => slow(row('absent')))
    fireEvent.click(screen.getByRole('button', { name: /Save Attendance/ }))
    await waitFor(() => expect(api.saveAttendance).toHaveBeenCalledWith(expect.objectContaining({ date: '2026-09-07', records: [{ studentId: 'st1', status: 'late' }] })))
  })

  it('takes pupils off the register who were refused, and keeps the other marks', async () => {
    const { ApiError } = await vi.importActual<typeof import('../../lib/http')>('../../lib/http')
    api.getAttendance.mockResolvedValue([KOFI, ESI].map((s) => ({ studentId: s.id, studentName: s.name, studentNo: s.studentNo, id: null, status: null })))
    api.saveAttendance.mockRejectedValueOnce(new ApiError(400, 'bad_request', 'Some students are not in this class: Kofi (now in Basic 8)', {
      leftOut: [{ studentId: 'st1', name: 'Kofi', reason: 'moved', className: 'Basic 8' }],
    })).mockResolvedValue(undefined)
    const { default: Page } = await import('../../app/(app)/attendance/page')
    render(React.createElement(Page))
    fireEvent.change((await screen.findByRole('option', { name: 'Basic 7' })).closest('select')!, { target: { value: 'c1' } })
    await screen.findByText('Kofi')
    fireEvent.click(screen.getAllByRole('button', { name: 'Late' }).at(-1)!) // Esi
    fireEvent.click(screen.getByRole('button', { name: /Save Attendance/ }))
    expect(await screen.findByText(/Kofi \(now in Basic 8\)\. Now taken off this list: save again for everyone else\./)).toBeInTheDocument()
    expect(screen.queryByText('Kofi')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Save Attendance/ }))
    await waitFor(() => expect(api.saveAttendance).toHaveBeenCalledTimes(2))
    expect(api.saveAttendance.mock.calls[1][0].records).toEqual([{ studentId: 'st2', status: 'late' }])
  })
})

describe('editing a parent', () => {
  it('hands over what the form showed, can empty a field, and leaves an untouched name as it was written', async () => {
    const shown: Parent = { id: 'p1', name: 'YAA MENSAH-Osei', phone: '0244000001', email: 'yaa@home.test', address: 'Accra', photoUrl: null, studentCount: 1 }
    search = 'id=p1'
    api.getParents.mockResolvedValue([shown])
    api.updateParent.mockResolvedValue(shown)
    const { default: Page } = await import('../../app/(app)/parents/edit/EditParent')
    render(React.createElement(Page))
    fireEvent.change(await screen.findByPlaceholderText('parent@email.com'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }))
    await waitFor(() => expect(push).toHaveBeenCalledWith('/parents'))
    expect(api.updateParent).toHaveBeenCalledWith(shown, { name: 'YAA MENSAH-Osei', phone: '0244000001', email: null, address: 'Accra', photoUrl: null })
  })
})

describe('a pupil never opened on this computer, while offline', () => {
  it('still shows the pupil, and does not pass off what is unknown as nothing', async () => {
    search = 'id=st1'
    const offline = 'You are offline, and this has not been opened on this computer yet.'
    api.getStudent.mockResolvedValue({ ...KOFI, gender: 'male', dateOfBirth: '2013-01-01', classId: 'c2', className: 'Basic 8' })
    for (const load of [api.getResults, api.getPayments, api.getInvoices]) load.mockRejectedValue(new Error(offline))
    const { default: Page } = await import('../../app/(app)/students/detail/StudentDetail')
    render(React.createElement(Page))
    expect(await screen.findByText('Basic 8')).toBeInTheDocument()
    expect(screen.getAllByText(offline)).toHaveLength(2)
    expect(screen.queryByText(/0\.00/)).toBeNull()
  })
})

describe('the printed bill', () => {
  const tables: { body: unknown[][] }[] = []
  vi.doMock('jspdf-autotable', () => ({ default: (doc: { lastAutoTable: object }, table: { body: unknown[][] }) => { tables.push(table); doc.lastAutoTable = { finalY: 10 } } }))
  vi.doMock('jspdf', () => ({ jsPDF: class {
    internal = { pageSize: { getWidth: () => 200 } }
    setFillColor() {} rect() {} setTextColor() {} setFontSize() {} setFont() {} getFont() { return { fontName: 'helvetica', fontStyle: 'normal' } } getStringUnitWidth() {} text() {} save() {}
  } }))
  const bill = {
    id: 'i1', invoiceNo: 'INV-1', status: 'issued', studentId: 'st1', studentName: 'Kofi', studentNo: 'ACS-1', className: 'Basic 7', termName: 'Term 1', issuedAt: '2026-09-08T10:00:00.000Z',
    totalMinor: 50_000, paidMinor: 30_000, balanceMinor: 20_000, lines: [{ id: 'l1', description: 'Tuition', amountMinor: 50_000 }],
  }
  const payment = (receiptNo: string, status: string, isProvisional: boolean) => ({ id: receiptNo, receiptNo, status, isProvisional, amountMinor: 10_000, method: 'cash', paidAt: '2026-09-08T10:00:00.000Z', notes: null })

  it('lists a payment that is still waiting as provisional, since it counts towards what was paid', async () => {
    search = 'id=i1'
    api.getInvoice.mockResolvedValue({ ...bill, payments: [payment('RCT-1', 'success', false), payment('Pending sync', 'pending', true), payment('RCT-3', 'pending', false)] })
    const { default: Page } = await import('../../app/(app)/billing/invoice/Invoice')
    render(React.createElement(Page))
    fireEvent.click(await screen.findByRole('button', { name: /Download PDF/ }))
    await waitFor(() => expect(tables).toHaveLength(2))
    expect(tables[1].body.map((row) => row[0])).toEqual(['RCT-1', 'Provisional'])
  })

  it('is not printed from the totals alone', async () => {
    search = 'id=i1'
    api.getInvoice.mockRejectedValue(new Error('You are offline'))
    api.getInvoiceTotals.mockResolvedValue({ ...bill, lines: [], payments: [], totalsOnly: true }) // 300 of 500 was paid
    const { default: Page } = await import('../../app/(app)/billing/invoice/Invoice')
    render(React.createElement(Page))
    expect(await screen.findByText(/Only its totals are known here/)).toBeInTheDocument()
    expect(screen.queryByText('No payments yet.')).toBeNull()
    expect(screen.getByRole('button', { name: /Download PDF/ })).toBeDisabled()
  })
})
