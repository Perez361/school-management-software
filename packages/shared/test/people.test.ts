import { describe, expect, it } from 'vitest'
import { checkLeaving, checkNewPassword, checkParent, checkPupil, checkStaff, JOB_TITLES, leftMark, teaches, tidyName, type ParentFields, type PupilFields, type StaffFields } from '../src/people'

describe('tidying a name', () => {
  it.each([
    ['kofi mensah', 'Kofi Mensah'],
    ['KOFI MENSAH-BOATENG', 'Kofi Mensah-Boateng'],
    ['  ama   ', 'Ama'],
    ["KWAME O'BRIEN", "Kwame O'Brien"],
    ['j.k. mensah', 'J.K. Mensah'],
    ['akosua ɔfɔri', 'Akosua Ɔfɔri'],
    ['ADWOA KƐSE', 'Adwoa Kɛse'],
    ['josé adéwalé', 'José Adéwalé'],
    ['ŋɔliwɔtsi ƒo', 'Ŋɔliwɔtsi Ƒo'],
    ['', ''],
  ])('%s becomes %s', (typed, tidied) => expect(tidyName(typed)).toBe(tidied))

  it.each(['Kofi McCarthy', 'Kwame Mensah II', 'YAA MENSAH-Osei', 'Akosua Ɔfɔri', 'Ama van Dyke'])('leaves %s as it was written', (name) => {
    expect(tidyName(name)).toBe(name)
  })

  it('changes nothing the second time', () => {
    for (const name of ['kofi mensah', 'AKOSUA ƆFƆRI', "o'brien", 'x']) expect(tidyName(tidyName(name))).toBe(tidyName(name))
  })
})

const pupil: PupilFields = { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2015-03-06', classId: 'c1', parentId: '', phone: '', address: '', studentNo: '', admittedOn: '2026-09-01' }
const parent: ParentFields = { name: 'Ama Mensah', phone: '0244000001', email: '', address: '' }
const member: StaffFields = { name: 'Yaw Boateng', jobTitle: 'Teacher', subject: '', classId: '', phone: '', email: '' }

describe('checking a form', () => {
  it('has nothing to say when only what is required is filled in', () => {
    expect(checkPupil(pupil, '2026-12-23')).toEqual({})
    expect(checkParent(parent)).toEqual({})
    expect(checkStaff(member)).toEqual({})
  })

  it('names every field that needs attention at once', () => {
    expect(checkPupil({ ...pupil, name: ' ', gender: '', dateOfBirth: '', classId: '' }, '2026-12-23')).toEqual({
      name: 'Enter the full name', gender: 'Choose the gender', dateOfBirth: 'Enter the date of birth', classId: 'Choose the class',
    })
    expect(checkParent({ ...parent, name: 'A', phone: '024', email: 'ama@home' })).toEqual({
      name: 'This full name is too short', phone: 'This phone number is too short', email: 'Enter an email address like name@example.com',
    })
    expect(checkStaff({ ...member, name: '', jobTitle: '', email: 'x' })).toEqual({
      name: 'Enter the full name', jobTitle: 'Choose the role', email: 'Enter an email address like name@example.com',
    })
  })

  it('refuses a date of birth in the future or with a mistyped year, and takes today', () => {
    const on = (dateOfBirth: string) => checkPupil({ ...pupil, dateOfBirth }, '2026-12-23').dateOfBirth
    expect(on('2026-12-24')).toBe('This date has not happened yet')
    expect(on('0015-03-06')).toBe('Check the year')
    expect(on('2015-02-29')).toBe('Enter the date of birth')
    expect(on('2015-13-01')).toBe('Enter the date of birth')
    expect(on('2026-12-23')).toBeUndefined()
  })
})

describe('student IDs and the date admitted', () => {
  const taken = (no: string) => (no === 'ACS/12' ? 'Ama Mensah' : undefined)

  it('may be left out for a new pupil, but not taken away from one', () => {
    expect(checkPupil(pupil, '2026-12-23', { heldBy: taken })).toEqual({})
    expect(checkPupil({ ...pupil, studentNo: ' ' }, '2026-12-23', { editing: true })).toEqual({ studentNo: 'Enter the student ID' })
  })

  it('must be free, however it is typed', () => {
    expect(checkPupil({ ...pupil, studentNo: ' acs/12' }, '2026-12-23', { heldBy: taken })).toEqual({ studentNo: 'Ama Mensah has this ID already' })
    expect(checkPupil({ ...pupil, studentNo: 'ACS/13' }, '2026-12-23', { heldBy: taken })).toEqual({})
  })

  it('refuses a date admitted before birth or in the future', () => {
    const on = (admittedOn: string) => checkPupil({ ...pupil, admittedOn }, '2026-12-23').admittedOn
    expect([on('2015-03-05'), on('2015-03-06'), on('2026-12-24'), on('')]).toEqual(['This is before the date of birth', undefined, 'This date has not happened yet', 'Enter the date they were admitted'])
  })
})

describe('leaving', () => {
  it('needs how and a day that has come', () => {
    expect(checkLeaving({ status: '', leftOn: '', leavingNote: '' }, '2026-12-23')).toEqual({ status: 'Choose how they left', leftOn: 'Enter the day they left' })
    expect(checkLeaving({ status: 'graduated', leftOn: '2026-12-24', leavingNote: 'x'.repeat(501) }, '2026-12-23'))
      .toEqual({ status: 'Choose how they left', leftOn: 'This day has not happened yet', leavingNote: 'This note is too long' })
    expect(checkLeaving({ status: 'transferred', leftOn: '2026-12-23', leavingNote: 'To Kumasi' }, '2026-12-23')).toEqual({})
  })

  it('is marked in lists', () => {
    expect(['active', 'graduated', 'transferred', 'withdrawn'].map(leftMark)).toEqual([null, 'Graduated', 'Left', 'Left'])
  })
})

describe('changing your own password', () => {
  const typed = { current: 'the-old-one', next: 'the-new-one', again: 'the-new-one' }
  it('takes a new password typed the same twice', () => {
    expect(checkNewPassword(typed)).toEqual({})
    expect(checkNewPassword({ ...typed, next: ' spaces ', again: ' spaces ' })).toEqual({})
  })

  it('says what is wrong with it', () => {
    expect(checkNewPassword({ current: '', next: '', again: '' })).toEqual({ current: 'Enter your current password', next: 'Enter a new password', again: 'Type the new password again' })
    expect(checkNewPassword({ ...typed, next: 'seven77', again: 'seven77' })).toEqual({ next: 'Use at least 8 characters' })
    expect(checkNewPassword({ ...typed, next: 'x'.repeat(201), again: 'x'.repeat(201) })).toEqual({ next: 'This password is too long' })
    expect(checkNewPassword({ ...typed, next: 'the-old-one', again: 'the-old-one' })).toEqual({ next: 'This is the password you have now' })
    expect(checkNewPassword({ ...typed, again: 'The-new-one' })).toEqual({ again: 'This is not the same as the new password' })
  })
})

describe('who teaches', () => {
  it('is everyone but the office roles, so another title never hides a subject or a class', () => {
    expect(JOB_TITLES.filter((t) => teaches(t.value)).map((t) => t.value)).toEqual(['Teacher'])
    expect(['Class Teacher', 'Subject Teacher', 'Headteacher'].every(teaches)).toBe(true)
  })
})
