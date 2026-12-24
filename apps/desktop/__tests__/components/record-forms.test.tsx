// @vitest-environment jsdom
// The pupil, parent and staff forms, for adding and for editing.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import React from 'react'
import { today } from '../../lib/format'
import { ApiError } from '../../lib/http'
import type { Parent, Staff, Student } from '../../lib/api'

// Whole screens are loaded inside the tests, which takes long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

const api = {
  getClasses: vi.fn(), getParents: vi.fn(), getSubjects: vi.fn(), getStaff: vi.fn(), getStudent: vi.fn(), getStudents: vi.fn(),
  createStudent: vi.fn(), updateStudent: vi.fn(), deleteStudent: vi.fn(), createParent: vi.fn(), updateParent: vi.fn(), createStaff: vi.fn(), updateStaff: vi.fn(),
}
vi.mock('../../lib/api', () => ({ api }))
const push = vi.fn()
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams('id=x1') }))
vi.mock('next/link', () => ({ default: ({ children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => React.createElement('a', props, children) }))
const sync = { pending: [], reviews: [], pushing: false, lastSyncAt: null, connection: 'online', readOnly: false }
vi.mock('../../lib/offline/use-sync', () => ({ useSync: () => ({ ...sync }) }))

const KOFI = {
  id: 'x1', studentNo: 'ACS-1', name: 'Kofi McCarthy', gender: 'male', dateOfBirth: '2015-03-06', classId: 'c1', className: 'JHS 1',
  parentId: 'p1', parentName: 'Ama Mensah', phone: null, address: 'Accra', photoUrl: null, status: 'active', admittedOn: '2024-09-02',
} as Student
const YAW: Staff = { id: 'x1', staffNo: 'STF-0001', name: 'Yaw McCarthy', jobTitle: 'Teacher', phone: '024', email: 'yaw@home.test', subject: 'Mathematics', classId: 'c1', className: 'JHS 1', userId: null, loginRole: null, loginStatus: null }

beforeEach(() => {
  vi.resetAllMocks()
  sync.connection = 'online'
  api.getClasses.mockResolvedValue([{ id: 'c1', name: 'JHS 1' }, { id: 'c2', name: 'JHS 2' }])
  api.getParents.mockResolvedValue([{ id: 'p1', name: 'Ama Mensah' }])
  api.getStudents.mockResolvedValue([])
  api.getSubjects.mockResolvedValue([{ id: 's1', name: 'Mathematics', code: 'MATH' }, { id: 's2', name: 'Robotics', code: 'ROB' }])
})

const screens = {
  'new pupil': () => import('../../app/(app)/students/new/page'),
  'edit pupil': () => import('../../app/(app)/students/edit/EditStudent'),
  'new parent': () => import('../../app/(app)/parents/new/page'),
  'edit parent': () => import('../../app/(app)/parents/edit/EditParent'),
  'new staff': () => import('../../app/(app)/staff/new/page'),
  'edit staff': () => import('../../app/(app)/staff/edit/EditStaff'),
}
async function open(which: keyof typeof screens) {
  const { default: Screen } = await screens[which]()
  render(React.createElement(Screen))
}
/** The input or select with this label. */
const field = (label: string) => screen.getByLabelText(new RegExp(`^${label}`)) as HTMLInputElement | HTMLSelectElement
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })
const save = () => fireEvent.click(screen.getByRole('button', { name: /^(Save|Try again)/ }))
const shows = (label: string) => { const f = field(label) as HTMLSelectElement; return f.selectedOptions[0]?.textContent }
const offers = (label: string) => [...(field(label) as HTMLSelectElement).options].map((o) => o.textContent)

describe('the pupil form', () => {
  it('says at each field what is missing, and saves nothing until it is right', async () => {
    await open('new pupil')
    save()
    for (const message of ['Enter the full name', 'Choose the gender', 'Enter the date of birth', 'Choose the class']) expect(await screen.findByText(message)).toBeInTheDocument()
    expect(field('Full Name')).toHaveAttribute('aria-invalid', 'true')
    expect(api.createStudent).not.toHaveBeenCalled()

    type('Full Name', '  akosua ɔfɔri '); type('Gender', 'female'); type('Date of Birth', '2015-03-06')
    await screen.findByRole('option', { name: 'JHS 2' }); type('Class', 'c2')
    save()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/students'))
    expect(api.createStudent.mock.calls).toEqual([[{
      name: 'Akosua Ɔfɔri', gender: 'female', dateOfBirth: '2015-03-06', classId: 'c2', parentId: null, phone: null, address: null, photoUrl: null,
      admittedOn: today(), // unless another day is given; the server gives the student ID
    }]])
  })

  it('adds a pupil once, however often Save is pressed', async () => {
    let answer: (v: object) => void = () => {}
    api.createStudent.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    await open('new pupil')
    await screen.findByRole('option', { name: 'JHS 1' })
    type('Full Name', 'Kofi'); type('Gender', 'male'); type('Date of Birth', '2015-03-06'); type('Class', 'c1')
    const form = document.querySelector('form')!
    fireEvent.submit(form); fireEvent.submit(form)
    await waitFor(() => expect(api.createStudent).toHaveBeenCalled())
    await act(async () => answer({}))
    fireEvent.submit(form) // while the page is leaving
    await act(async () => {})
    expect(api.createStudent).toHaveBeenCalledTimes(1)
  })

  it('checks an edit as it does a new pupil', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    await open('edit pupil')
    await screen.findByText('Save Changes')
    type('Date of Birth', ''); type('Full Name', 'K')
    save()
    expect(await screen.findByText('Enter the date of birth')).toBeInTheDocument()
    expect(screen.getByText('This full name is too short')).toBeInTheDocument()
    expect(api.updateStudent).not.toHaveBeenCalled()
  })

  it('hands over what it showed, can empty a field, and leaves an untouched name as it was written', async () => {
    const shown = { ...KOFI, name: 'KOFI MENSAH' }
    api.getStudent.mockResolvedValue(shown)
    await open('edit pupil')
    await screen.findByText('Save Changes')
    type('Address', ' ')
    save()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/students/detail?id=x1'))
    expect(api.updateStudent).toHaveBeenCalledWith(shown, {
      name: 'KOFI MENSAH', gender: 'male', dateOfBirth: '2015-03-06', classId: 'c1', parentId: 'p1', phone: null, address: null, photoUrl: null,
      studentNo: 'ACS-1', admittedOn: '2024-09-02',
    })
  })

  it('shows and keeps the class and parent while the lists are still coming, and after', async () => {
    let arrive: (list: object[]) => void = () => {}
    api.getStudent.mockResolvedValue(KOFI)
    api.getClasses.mockReturnValue(new Promise((resolve) => { arrive = resolve }))
    await open('edit pupil')
    await screen.findByText('Save Changes')
    expect([shows('Class'), shows('Parent')]).toEqual(['JHS 1', 'Ama Mensah'])
    // Their class comes after another one, so its option changes place.
    await act(async () => arrive([{ id: 'c0', name: 'JHS 0' }, { id: 'c1', name: 'JHS 1' }]))
    expect(offers('Class')).toEqual(['Select class', 'JHS 0', 'JHS 1'])
    expect(shows('Class')).toBe('JHS 1')
  })

  it('can still be saved when the lists can’t be loaded', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.getClasses.mockRejectedValue(new Error('offline')); api.getParents.mockRejectedValue(new Error('offline'))
    await open('edit pupil')
    await screen.findByText('Save Changes')
    expect(await screen.findAllByText('The other choices could not be loaded.')).toHaveLength(2)
    expect([shows('Class'), shows('Parent')]).toEqual(['JHS 1', 'Ama Mensah'])
    save()
    await waitFor(() => expect(api.updateStudent.mock.calls[0]?.[1]).toMatchObject({ classId: 'c1', parentId: 'p1' }))
  })

  it('says why it was not saved, and can be saved again', async () => {
    api.getStudent.mockResolvedValue(KOFI)
    api.updateStudent.mockRejectedValueOnce(new Error('Class not found'))
    await open('edit pupil')
    await screen.findByText('Save Changes')
    save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Class not found')
    expect(push).not.toHaveBeenCalled()
    save()
    await waitFor(() => expect(push).toHaveBeenCalled())
  })
})

describe('a record that can’t be opened', () => {
  it('has no form to save over it with', async () => {
    api.getStaff.mockResolvedValue([])
    await open('edit staff')
    expect(await screen.findByRole('alert')).toHaveTextContent('This staff member is not on the school’s records any more.')
    expect(document.querySelector('form')).toBeNull()
  })

  it('opens when trying again works', async () => {
    api.getStudent.mockRejectedValueOnce(new Error('Cannot reach the server.')).mockResolvedValue(KOFI)
    await open('edit pupil')
    expect(await screen.findByRole('alert')).toHaveTextContent('Cannot reach the server.')
    expect(document.querySelector('form')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Save Changes')
    expect(field('Full Name').value).toBe('Kofi McCarthy')
  })
})

describe('the parent form', () => {
  it('checks the phone and email before saving, and sends nothing for an empty field', async () => {
    await open('new parent')
    type('Full Name', 'AMA MENSAH'); type('Phone', '024'); type('Email', 'ama@home')
    save()
    expect(await screen.findByText('This phone number is too short')).toBeInTheDocument()
    expect(screen.getByText('Enter an email address like name@example.com')).toBeInTheDocument()
    expect(api.createParent).not.toHaveBeenCalled()
    type('Phone', '0244000001'); type('Email', '')
    save()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/parents'))
    expect(api.createParent).toHaveBeenCalledWith({ name: 'Ama Mensah', phone: '0244000001', email: null, address: null, photoUrl: null })
  })

  it('says when the parent is no longer there', async () => {
    api.getParents.mockResolvedValue([{ id: 'p2', name: 'Someone Else' } as Parent])
    await open('edit parent')
    expect(await screen.findByRole('alert')).toHaveTextContent('This parent is not on the school’s records any more.')
  })
})

describe('the staff form', () => {
  it('offers the school’s own subjects, and all of them together', async () => {
    await open('new staff')
    await screen.findByRole('option', { name: 'Robotics' })
    expect(offers('Subject Taught')).toEqual(['No subject', 'All subjects', 'Mathematics', 'Robotics'])
    expect(offers('Role')).toEqual(['Select role', 'Teacher', 'Admin', 'Headmaster / Headmistress', 'Bursar'])
  })

  it('shows and keeps a role and a subject that are not on its lists', async () => {
    const shown = { ...YAW, jobTitle: 'Class Teacher', subject: 'Latin' }
    api.getStaff.mockResolvedValue([shown])
    await open('edit staff')
    await screen.findByRole('option', { name: 'Robotics' })
    expect([shows('Role'), shows('Subject Taught'), shows('Class Teacher Of')]).toEqual(['Class Teacher', 'Latin', 'JHS 1'])
    type('Phone', '')
    save()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/staff'))
    expect(api.updateStaff).toHaveBeenCalledWith(shown, { name: 'Yaw McCarthy', jobTitle: 'Class Teacher', subject: 'Latin', classId: 'c1', phone: null, email: 'yaw@home.test' })
  })

  it('takes a teacher’s subject and class off them when they get an office role, and says so first', async () => {
    api.getStaff.mockResolvedValue([YAW])
    await open('edit staff')
    await screen.findByText('Save Changes')
    expect(screen.queryByRole('status')).toBeNull()
    type('Role', 'Bursar')
    expect(await screen.findByRole('status')).toHaveTextContent('They are recorded as teaching Mathematics and as class teacher of JHS 1. Saving with this role removes both.')
    type('Role', 'Teacher')
    expect([shows('Subject Taught'), shows('Class Teacher Of')]).toEqual(['Mathematics', 'JHS 1'])
    type('Role', 'Bursar')
    save()
    await waitFor(() => expect(api.updateStaff).toHaveBeenCalled())
    expect(api.updateStaff.mock.calls[0][1]).toMatchObject({ jobTitle: 'Bursar', subject: null, classId: null })
  })

  it('sends the same person again after a lost answer, exactly as before', async () => {
    api.createStaff.mockRejectedValueOnce(new ApiError(0, 'offline', 'no answer')).mockResolvedValueOnce({})
    await open('new staff')
    type('Full Name', 'kwame asare'); type('Phone', '0244000001')
    save()
    expect(await screen.findByRole('alert')).toHaveTextContent('it won’t be saved twice')
    expect(field('Full Name')).toBeDisabled()
    save()
    await waitFor(() => expect(push).toHaveBeenCalledWith('/staff'))
    const [first, second] = api.createStaff.mock.calls.map(([sent]) => sent)
    expect(first).toMatchObject({ name: 'Kwame Asare', jobTitle: 'Teacher', phone: '0244000001', subject: null, classId: null, email: null })
    expect(first.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(second).toEqual(first)
  })

  it('can be corrected and saved when the server refused it', async () => {
    api.createStaff.mockRejectedValueOnce(new ApiError(404, 'not_found', 'Class not found')).mockResolvedValueOnce({})
    await open('new staff')
    type('Full Name', 'Kwame')
    save()
    expect(await screen.findByRole('alert')).toHaveTextContent('Class not found')
    type('Full Name', 'Kwame Asare')
    save()
    await waitFor(() => expect(push).toHaveBeenCalled())
    expect(api.createStaff.mock.calls[1][0].name).toBe('Kwame Asare')
  })

  it('needs a connection, unlike pupils and parents', async () => {
    sync.connection = 'offline'
    await open('new staff')
    expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled()
    expect(screen.getByText('Saving this needs a connection.')).toBeInTheDocument()
  })
})
