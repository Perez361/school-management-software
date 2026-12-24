// Pupils, parents and staff: the forms and the server agree on what may be
// saved, staff are never added twice, and a renamed subject stays with whoever
// teaches it.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkParent, checkPupil, checkStaff, type ParentFields, type PupilFields, type StaffFields } from '@sms/shared/people'
import { parentBody } from '../src/routes/parents.js'
import { staffBody } from '../src/routes/staff.js'
import { studentBody } from '../src/routes/students.js'
import { as, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

const classId = randomUUID()
const pupil: PupilFields = { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2015-03-06', classId, parentId: '', phone: '', address: '', studentNo: '', admittedOn: '2026-09-01' }
const parent: ParentFields = { name: 'Ama Mensah', phone: '0244000001', email: '', address: '' }
const member: StaffFields = { name: 'Yaw Boateng', jobTitle: 'Teacher', subject: '', classId: '', phone: '', email: '' }

const names = ['', ' ', 'A', 'Al', ' A ', 'Akosua Ɔfɔri', 'x'.repeat(200), 'x'.repeat(201)]
const phones = ['', '  ', '024', '02440', '+233 24 400 0001', '0'.repeat(40), '0'.repeat(41)]
const addresses = ['', 'Accra', 'x'.repeat(500), 'x'.repeat(501)]
const emails = ['', '  ', 'ama', 'ama@home', 'ama@home.test', 'ama.o+kids@mail.home.test', '.ama@home.test', 'a..b@home.test', 'ama@-home.test', 'ama o@home.test', `${'a'.repeat(244)}@home.test`, `${'a'.repeat(245)}@home.test`]

/** Every way of changing one field, with the field's name. */
const oneAtATime = <F extends object>(form: F, tries: { [K in keyof F]?: string[] }): [string, F][] =>
  Object.entries(tries as Record<string, string[]>).flatMap(([field, values]) => values.map((v): [string, F] => [`${field} = ${v.slice(0, 40)}${v.length > 40 ? `… (${v.length})` : ''}`, { ...form, [field]: v }]))
/** The forms send nothing for an empty field (and a new pupil without a student ID gets one from the server). */
const sent = (form: object) => Object.fromEntries(Object.entries(form).map(([field, v]) => [field, v.trim() || (field === 'name' ? v : field === 'studentNo' ? undefined : null)]))

describe('what a form lets through and what the server takes', () => {
  it.each(oneAtATime(pupil, { name: names, gender: ['', 'male', 'female', 'other'], dateOfBirth: ['', '2015-02-29', '2016-02-29', '06/03/2015'], classId: ['', classId], phone: phones, address: addresses, studentNo: ['', '  ', 'acs/12', '0'.repeat(40), '0'.repeat(41)], admittedOn: ['2026-02-29', '2024-02-29'] }))('is the same for a pupil with %s', (_, form) => {
    expect(Object.keys(checkPupil(form, '2026-12-23')).length === 0).toBe(studentBody.safeParse(sent(form)).success)
  })
  it.each(oneAtATime(parent, { name: names, phone: phones, email: emails, address: addresses }))('is the same for a parent with %s', (_, form) => {
    expect(Object.keys(checkParent(form)).length === 0).toBe(parentBody.safeParse(sent(form)).success)
  })
  it.each(oneAtATime(member, { name: names, jobTitle: ['', 'Teacher', 'Class Teacher', 'x'.repeat(101)], phone: phones, email: emails }))('is the same for a staff member with %s', (_, form) => {
    expect(Object.keys(checkStaff(form)).length === 0).toBe(staffBody.safeParse(sent(form)).success)
  })
})

describe.skipIf(!hasDatabase)('staff', () => {
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let other: ReturnType<typeof as>
  const yaw = { name: 'Yaw Boateng', jobTitle: 'Teacher', phone: '024', email: 'yaw@home.test', subject: 'Mathematics' }
  const list = async (api = admin) => (await api.get('/staff')).body as { id: string; staffNo: string; name: string; subject: string | null; phone: string | null; email: string | null }[]

  beforeAll(async () => {
    ctx = await setUp()
    const [a, b] = await Promise.all([signUpSchool(ctx, 'People School'), signUpSchool(ctx, 'People Other')])
    admin = as(ctx, a.token); other = as(ctx, b.token)
  })
  afterAll(async () => ctx?.close())

  it('are added once, however often the same form is sent', async () => {
    const before = (await list()).length
    const id = randomUUID()
    const first = await admin.post('/staff', { id, ...yaw })
    const again = await admin.post('/staff', { id, ...yaw })
    expect([first.status, again.status]).toEqual([201, 201])
    expect(first.body).toMatchObject({ id, ...yaw })
    expect(again.body).toEqual(first.body)

    const atOnce = randomUUID()
    const answers = await Promise.all([1, 2, 3].map(() => admin.post('/staff', { id: atOnce, ...yaw, name: 'Esi Ampah' })))
    expect(answers.map((a) => a.status)).toEqual([201, 201, 201])
    expect(new Set(answers.map((a) => a.body.staffNo)).size).toBe(1)
    expect((await list()).length).toBe(before + 2)
  })

  it('are still added without an id, as older desktops send them', async () => {
    const before = (await list()).length
    const [one, two] = [await admin.post('/staff', yaw), await admin.post('/staff', yaw)]
    expect([one.status, two.status]).toEqual([201, 201])
    expect(one.body.id).not.toBe(two.body.id)
    expect((await list()).length).toBe(before + 2)
  })

  it('of one school can’t be reached by sending their id from another', async () => {
    const mine = await admin.post('/staff', { id: randomUUID(), ...yaw })
    const theirs = await other.post('/staff', { id: mine.body.id, name: 'Someone Else', jobTitle: 'Teacher' })
    expect(theirs.status).toBe(409)
    expect(JSON.stringify(theirs.body)).not.toContain('Yaw')
    expect((await list()).find((m) => m.id === mine.body.id)?.name).toBe('Yaw Boateng')
  })

  it('keep what an edit does not mention', async () => {
    const { id } = (await admin.post('/staff', yaw)).body
    expect((await admin.patch(`/staff/${id}`, { phone: null })).body).toMatchObject({ ...yaw, phone: null })
  })

  it('follow a subject that is renamed, in their own school only', async () => {
    const id = async (api: ReturnType<typeof as>, name: string) => (await api.get('/subjects')).body.find((s: { name: string }) => s.name === name).id
    const [ama, kojo, theirs] = [
      (await admin.post('/staff', { ...yaw, name: 'Ama', subject: 'French' })).body.id,
      (await admin.post('/staff', { ...yaw, name: 'Kojo', subject: 'Social Studies' })).body.id,
      (await other.post('/staff', { ...yaw, name: 'Efua', subject: 'French' })).body.id,
    ]
    const french = await id(admin, 'French')
    expect((await admin.patch(`/subjects/${french}`, { code: 'FR' })).status).toBe(200)
    expect((await list()).find((m) => m.id === ama)?.subject).toBe('French')
    expect((await admin.patch(`/subjects/${french}`, { name: 'French Language' })).status).toBe(200)
    const after = await list()
    expect(after.find((m) => m.id === ama)?.subject).toBe('French Language')
    expect(after.find((m) => m.id === kojo)?.subject).toBe('Social Studies')
    expect((await list(other)).find((m) => m.id === theirs)?.subject).toBe('French')
    expect((await admin.patch(`/subjects/${randomUUID()}`, { name: 'Nothing' })).status).toBe(404)
  })
})
