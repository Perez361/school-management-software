// @vitest-environment jsdom
// Pupils who leave: marking and finding them, bringing them back, who can be
// deleted, and student IDs on the pupil form.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import React from 'react'
import type { Student } from '../../lib/api'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getParents: vi.fn(), getStudents: vi.fn(), getStudent: vi.fn(), getResults: vi.fn(), getPayments: vi.fn(), getInvoices: vi.fn(), getInvoice: vi.fn(),
  updateStudent: vi.fn(), createStudent: vi.fn(), deleteStudent: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api }))
const push = vi.fn()
let search = 'id=st1'
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams(search) }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
let admin = true
const can = (feature: string) => admin || feature === 'results'
vi.mock('../../lib/auth-context', () => ({ useAuth: () => ({ can, user: { role: 'admin' } }) }))
vi.mock('../../lib/terms', () => ({ useSelectedTerm: () => ['t1', vi.fn()], TermSelect: () => null }))
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ pending: [], reviews: [], connection: 'online', readOnly: false }) }))
vi.mock('../../lib/format', async (original) => ({ ...await original<object>(), today: () => '2026-12-23' }))

const KOFI = {
  id: 'st1', studentNo: 'ACS-1', name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2013-01-01', classId: 'c1', className: 'JHS 1', status: 'active',
  phone: null, address: null, photoUrl: null, admittedOn: '2024-09-02', leftOn: null, leavingNote: null, createdAt: '2026-09-01T08:00:00.000Z', parentId: null, parentName: null, parentPhone: null, parentEmail: null,
} as Student
const GONE: Student = { ...KOFI, id: 'st2', name: 'Esi Boateng', studentNo: 'ACS-2', status: 'transferred', leftOn: '2026-12-01', leavingNote: 'Moved to Kumasi' }
const bill = (paidMinor: number) => ({ id: 'i1', studentId: 'st1', invoiceNo: 'INV-1', termId: 't1', totalMinor: 50_000, paidMinor, balanceMinor: 50_000 - paidMinor, status: 'issued' })

beforeEach(() => {
  vi.resetAllMocks()
  admin = true; search = 'id=st1'
  api.getClasses.mockResolvedValue([{ id: 'c1', name: 'JHS 1' }, { id: 'c2', name: 'JHS 2' }])
  api.getStudents.mockResolvedValue([KOFI, GONE])
  for (const load of [api.getParents, api.getResults, api.getPayments, api.getInvoices]) load.mockResolvedValue([])
})

const pages = {
  pupil: () => import('../../app/(app)/students/detail/StudentDetail'),
  list: () => import('../../app/(app)/students/page'),
  'new pupil': () => import('../../app/(app)/students/new/page'),
  'edit pupil': () => import('../../app/(app)/students/edit/EditStudent'),
  payment: () => import('../../app/(app)/billing/new/page'),
}
async function open(which: keyof typeof pages) {
  const { default: Page } = await pages[which]()
  render(React.createElement(Page))
}
const press = (name: string | RegExp, within_: ReturnType<typeof within> | typeof screen = screen) => fireEvent.click(within_.getByRole('button', { name }))
const fill = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('marking a pupil as left', () => {
  it('shows what they owe first, then saves how and when they left', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.getInvoices.mockResolvedValue([bill(20_000)])
    api.updateStudent.mockResolvedValue({ ...KOFI, status: 'transferred', leftOn: '2026-12-20', leavingNote: 'To Kumasi' })
    await open('pupil')
    fireEvent.click(await screen.findByRole('button', { name: 'Student left' }))
    const form = screen.getByRole('form', { name: 'Student left' })
    expect(form).toHaveTextContent('They owe GH₵ 300.00. The bills stay owed')
    press('Mark as left')
    expect(form).toHaveTextContent('Choose how they left')
    expect(api.updateStudent).not.toHaveBeenCalled()
    fill(/^How they left/, 'transferred'); fill(/^Last day/, '2026-12-20'); fill(/^Note/, ' To Kumasi ')
    press('Mark as left')
    expect(await screen.findByText(/Transferred to another school · last day 20 Dec 2026/)).toHaveTextContent('To Kumasi')
    expect(api.updateStudent).toHaveBeenCalledWith(KOFI, { status: 'transferred', leftOn: '2026-12-20', leavingNote: 'To Kumasi' })
    expect(screen.queryByRole('button', { name: 'Student left' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change class' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Bring back' })).toBeInTheDocument()
  })

  it('does not say they owe nothing when that isn’t known', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.getInvoices.mockRejectedValue(new Error('You are offline'))
    await open('pupil')
    fireEvent.click(await screen.findByRole('button', { name: 'Student left' }))
    expect(screen.getByRole('form', { name: 'Student left' })).toHaveTextContent('What they owe can’t be shown')
  })

  it('says why it was refused, and keeps what was filled in', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.updateStudent.mockRejectedValue(new Error('The day they left has not happened yet'))
    await open('pupil')
    fireEvent.click(await screen.findByRole('button', { name: 'Student left' }))
    fill(/^How they left/, 'withdrawn')
    press('Mark as left')
    expect(await screen.findByRole('alert')).toHaveTextContent('has not happened yet')
    expect(screen.getByLabelText(/^How they left/)).toHaveValue('withdrawn')
  })

  it('is for administrators: a teacher only sees where the pupil is', async () => {
    admin = false
    api.getStudent.mockResolvedValue(GONE)
    await open('pupil')
    expect(await screen.findByText('Left')).toBeInTheDocument()
    expect(screen.getByText('Moved to Kumasi')).toBeInTheDocument()
    for (const name of ['Bring back', 'Student left', 'Change class']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByRole('link', { name: /Edit Student/ })).toBeNull()
  })
})

describe('bringing a pupil back, and changing class', () => {
  it('puts them in the class chosen, starting from their own', async () => {
    api.getStudent.mockResolvedValue({ ...GONE, status: 'graduated', leavingNote: null })
    api.updateStudent.mockResolvedValue({ ...GONE, status: 'active', leftOn: null, leavingNote: null, classId: 'c2', className: 'JHS 2' })
    await open('pupil')
    expect(await screen.findByText('Graduated')).toBeInTheDocument()
    press('Bring back')
    expect(screen.getByLabelText(/^Class they come back to/)).toHaveValue('c1')
    fill(/^Class they come back to/, 'c2')
    press('Bring back', within(screen.getByRole('form', { name: 'Bring back' })))
    expect(await screen.findByRole('status')).toHaveTextContent('Back at the school')
    expect(api.updateStudent.mock.calls[0][1]).toEqual({ status: 'active', classId: 'c2', leftOn: null, leavingNote: null })
    expect(screen.getByRole('button', { name: 'Student left' })).toBeInTheDocument()
  })

  it('changes only the class for a pupil at the school', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.updateStudent.mockResolvedValue({ ...KOFI, classId: 'c2', className: 'JHS 2' })
    await open('pupil')
    fireEvent.click(await screen.findByRole('button', { name: 'Change class' }))
    const form = within(screen.getByRole('form', { name: 'Change class' }))
    press('Change class', form)
    expect(form.getByText('Choose the class')).toBeInTheDocument()
    fill(/^New class/, 'c2')
    press('Change class', form)
    expect(await screen.findByRole('status')).toHaveTextContent('Class changed')
    expect(screen.getByText('JHS 2')).toBeInTheDocument()
    expect(api.updateStudent).toHaveBeenCalledWith(KOFI, { classId: 'c2' })
  })
})

describe('the pupil list', () => {
  it('shows who is at the school, and who left when asked', async () => {
    api.getStudents.mockImplementation(async ({ status }: { status: string }) => (status === 'active' ? [KOFI] : status === 'left' ? [GONE] : [KOFI, GONE]))
    await open('list')
    expect(await screen.findByText('Kofi Mensah')).toBeInTheDocument()
    expect(screen.getByText('1 student enrolled')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'left' } })
    expect(await screen.findByText('Esi Boateng')).toBeInTheDocument()
    expect(screen.queryByText('Kofi Mensah')).toBeNull()
    expect(screen.getByText('1 student who left')).toBeInTheDocument()
    expect(within(screen.getByText('Esi Boateng').closest('tr')!).getByText('Left')).toHaveAttribute('title', 'Last day 1 Dec 2026')
  })

  it('says why a pupil with records can’t be deleted, and keeps them on the list', async () => {
    api.getStudents.mockResolvedValue([KOFI])
    api.deleteStudent.mockRejectedValue(new Error('Kofi Mensah has bills on the records, so can’t be deleted.'))
    await open('list')
    await screen.findByText('Kofi Mensah')
    fireEvent.click(screen.getByTitle('Delete'))
    expect(screen.getByText('Only for a student added by mistake.')).toBeInTheDocument()
    press('Delete', within(screen.getByText('Kofi Mensah').closest('tr')!))
    expect(await screen.findByRole('alert')).toHaveTextContent('has bills on the records')
    expect(screen.getByText('Kofi Mensah')).toBeInTheDocument()
  })
})

describe('student IDs and the date admitted', () => {
  it('may be left empty for the next free ID, and can’t be one that someone has, or had', async () => {
    await open('new pupil')
    await screen.findByRole('option', { name: 'JHS 1' })
    fill(/^Full Name/, 'Yaw Asare'); fill(/^Gender/, 'male'); fill(/^Date of Birth/, '2014-01-01'); fill(/^Class/, 'c1'); fill(/^Date Admitted/, '2022-09-05')
    fill(/^Student ID/, 'acs-2')
    press(/Save Student/)
    expect(await screen.findByText('Esi Boateng has this ID already')).toBeInTheDocument()
    expect(api.createStudent).not.toHaveBeenCalled()
    fill(/^Student ID/, '')
    press(/Save Student/)
    await waitFor(() => expect(api.createStudent).toHaveBeenCalled())
    expect(api.createStudent.mock.calls[0][0]).toMatchObject({ name: 'Yaw Asare', admittedOn: '2022-09-05' })
    expect(api.createStudent.mock.calls[0][0]).not.toHaveProperty('studentNo')
  })

  it('never takes the pupil being added for someone who has the ID', async () => {
    let arrive: (list: Student[]) => void = () => {}
    api.getStudents.mockReturnValue(new Promise((resolve) => { arrive = resolve }))
    api.createStudent.mockRejectedValueOnce(new Error('Your plan is full')).mockResolvedValueOnce({})
    await open('new pupil')
    await screen.findByRole('option', { name: 'JHS 1' })
    fill(/^Full Name/, 'Yaw Asare'); fill(/^Gender/, 'male'); fill(/^Date of Birth/, '2014-01-01'); fill(/^Class/, 'c1'); fill(/^Student ID/, 'ADM/9')
    press(/Save Student/)
    expect(await screen.findByText('Your plan is full')).toBeInTheDocument()
    // The list comes only now, made while their admission was on its way.
    await act(async () => arrive([{ ...KOFI, id: 'new', name: 'Yaw Asare', studentNo: 'ADM/9' }]))
    press(/Save Student/)
    await waitFor(() => expect(push).toHaveBeenCalledWith('/students'))
  })

  it('can be corrected later, but not taken away', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    await open('edit pupil')
    await screen.findByText('Save Changes')
    expect(screen.getByLabelText(/^Date Admitted/)).toHaveValue('2024-09-02')
    fill(/^Student ID/, '')
    press(/Save Changes/)
    expect(await screen.findByText('Enter the student ID')).toBeInTheDocument()
    fill(/^Student ID/, ' adm/7 ')
    press(/Save Changes/)
    await waitFor(() => expect(api.updateStudent).toHaveBeenCalled())
    expect(api.updateStudent.mock.calls[0][1]).toMatchObject({ studentNo: 'ADM/7', admittedOn: '2024-09-02' })
  })

  it('stay open for a pupil whose ID the server hasn’t given yet', async () => {
    api.getStudent.mockResolvedValue({ ...KOFI, studentNo: 'Pending sync' })
    await open('edit pupil')
    await screen.findByText('Save Changes')
    expect(screen.getByLabelText(/^Student ID/)).toHaveValue('')
    fill(/^Address/, 'Accra')
    press(/Save Changes/)
    await waitFor(() => expect(api.updateStudent).toHaveBeenCalled())
    expect(api.updateStudent.mock.calls[0][1]).not.toHaveProperty('studentNo')
  })
})

describe('taking a payment', () => {
  it('offers those who left too, after everyone else', async () => {
    search = ''
    api.getStudents.mockResolvedValue([GONE, KOFI])
    await open('payment')
    await screen.findByRole('option', { name: /Kofi/ })
    expect(screen.getAllByRole('option', { name: /ACS-/ }).map((o) => o.textContent)).toEqual(['Kofi Mensah (ACS-1)', 'Esi Boateng (ACS-2) · left'])
  })
})
