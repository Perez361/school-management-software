// Reports built in the background (Phase 7): requesting them, the worker
// building them fairly across schools, downloading, and publishing results.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { claimNextJob, runPendingJobs, PER_SCHOOL } from '../src/lib/report-jobs.js'
import { diskStorage } from '../src/lib/storage.js'
import { addStaffLogin, as, hasDatabase, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

const pages = (pdf: Buffer) => (pdf.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length

describe.skipIf(!hasDatabase)('background reports', () => {
  const storage = diskStorage(mkdtempSync(path.join(tmpdir(), 'sms-reports-')))
  let ctx: TestContext
  let school: TestSchool
  let other: TestSchool
  let admin: ReturnType<typeof as>
  let teacher: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let accountantToken: string
  let termId: string
  let jhs1: string
  let jhs2: string

  const run = () => runPendingJobs(ctx.db, storage, { onlySchoolIds: [school.id, other.id] })
  const download = (token: string, jobId: string) =>
    ctx.app.inject({ method: 'GET', url: `/v1/reports/jobs/${jobId}/file`, headers: { authorization: `Bearer ${token}` } })

  beforeAll(async () => {
    ctx = await setUp({ storage })
    school = await signUpSchool(ctx, 'Report School')
    other = await signUpSchool(ctx, 'Other School')
    admin = as(ctx, school.token)
    teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    accountantToken = (await addStaffLogin(ctx, school, 'accountant')).token
    accountant = as(ctx, accountantToken)

    jhs1 = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
    jhs2 = (await admin.post('/classes', { name: 'JHS 2', level: 'JHS' })).body.id
    const add = (name: string, classId: string) => admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-01-01', classId })
    const students = [
      (await add('Ama Owusu', jhs1)).id, (await add('Esi Boateng', jhs1)).id, (await add('Abena Mensah', jhs1)).id,
      (await add('Akua Asante', jhs2)).id,
    ]
    termId = (await admin.get('/academic-years')).body[0].terms.find((t: { isCurrent: boolean }) => t.isCurrent).id
    // Results for the first three (the fourth has none yet).
    await ctx.db.withSchool(school.id, async (tx) => {
      const subjects = await tx.selectFrom('subjects').select('id').limit(2).execute()
      await tx.insertInto('results').values(students.slice(0, 3).flatMap((studentId, i) => subjects.map((s) => ({
        schoolId: school.id, studentId, subjectId: s.id, termId, classId: jhs1, ca: 40 - i * 5, exam: 80 - i * 10, total: 80 - i * 10, grade: 'A',
      })))).execute()
    })
  })

  afterAll(async () => { await ctx?.close() })

  it('builds a class’s report cards in the background, two to a page', async () => {
    const req = await teacher.post('/reports/jobs', { kind: 'report_cards', classId: jhs1 })
    expect(req.status).toBe(202)
    expect(req.body).toMatchObject({ kind: 'report_cards', status: 'queued', classId: jhs1, termId })
    expect((await download(school.token, req.body.id)).statusCode).toBe(400) // not ready

    expect(await run()).toBe(1)
    const jobs = (await teacher.get('/reports/jobs')).body
    expect(jobs[0]).toMatchObject({ id: req.body.id, status: 'done', progress: 3, total: 3, className: 'JHS 1', termName: 'Term 1' })
    expect(jobs[0].fileName).toMatch(/^Report cards - JHS 1 - Term 1 \d{4}-\d{4}\.pdf$/)

    const file = await download(school.token, req.body.id)
    expect(file.statusCode).toBe(200)
    expect(file.headers['content-type']).toBe('application/pdf')
    expect(file.headers['content-disposition']).toContain('Report cards - JHS 1')
    expect(file.rawPayload.subarray(0, 5).toString()).toBe('%PDF-')
    expect(pages(file.rawPayload)).toBe(2) // 3 cards
  })

  it('does the whole school when no class is given, and keeps schools apart', async () => {
    const req = await admin.post('/reports/jobs', { kind: 'report_cards' })
    await run()
    const job = (await admin.get('/reports/jobs')).body.find((j: { id: string }) => j.id === req.body.id)
    expect(job).toMatchObject({ status: 'done', total: 4, className: null })
    expect(job.fileName).toMatch(/All classes/)
    // Another school can't see or download it.
    expect((await as(ctx, other.token).get('/reports/jobs')).body).toEqual([])
    expect((await download(other.token, req.body.id)).statusCode).toBe(404)
  })

  it('fee statements need billing access, and say why when there is nothing to print', async () => {
    expect((await teacher.post('/reports/jobs', { kind: 'fee_statements' })).status).toBe(403)
    const req = await accountant.post('/reports/jobs', { kind: 'fee_statements' })
    expect(req.status).toBe(202)
    await run()
    const job = (await accountant.get('/reports/jobs')).body.find((j: { id: string }) => j.id === req.body.id)
    expect(job.status).toBe('failed')
    expect(job.error).toMatch(/no invoices/)

    await admin.post('/fee-items', { name: 'Tuition', amountMinor: 150_000 })
    expect((await accountant.post('/invoices/generate', {})).body.created).toBe(4)
    const again = await accountant.post('/reports/jobs', { kind: 'fee_statements', classId: jhs2 })
    await run()
    const file = await download(accountantToken, again.body.id)
    expect(file.statusCode).toBe(200)
    expect(pages(file.rawPayload)).toBe(1)
  })

  it('shares the worker fairly: a school with jobs running waits while another school’s job goes first', async () => {
    const otherTerm = (await as(ctx, other.token).get('/academic-years')).body[0].terms.find((t: { isCurrent: boolean }) => t.isCurrent).id
    const enqueue = (s: TestSchool, term: string) => ctx.db.withSchool(s.id, (tx) =>
      tx.insertInto('reportJobs').values({ schoolId: s.id, kind: 'report_cards', termId: term }).execute())
    for (let i = 0; i < PER_SCHOOL + 1; i++) await enqueue(school, termId)
    await enqueue(other, otherTerm)

    const only = [school.id, other.id]
    const first = await claimNextJob(ctx.db, only)
    const second = await claimNextJob(ctx.db, only)
    const third = await claimNextJob(ctx.db, only)
    const fourth = await claimNextJob(ctx.db, only)
    // The other school gets its turn as soon as this school has one running.
    expect([first?.schoolId, second?.schoolId]).toContain(other.id)
    // Never more than PER_SCHOOL of one school running at once.
    expect([first, second, third].filter((j) => j?.schoolId === school.id).length).toBeLessThanOrEqual(PER_SCHOOL)
    expect(fourth).toBeNull()
    // Leave nothing running for the next test.
    await ctx.db.withBypass((tx) => tx.updateTable('reportJobs').set({ status: 'failed' }).where('schoolId', 'in', only).where('status', 'in', ['queued', 'running']).execute())
  })

  it('publishing results makes each student’s report card for the parents’ app (administrators only)', async () => {
    expect((await teacher.post(`/terms/${termId}/publish-results`)).status).toBe(403)
    const pub = await admin.post(`/terms/${termId}/publish-results`)
    expect(pub.status).toBe(202)
    await run()

    const status = (await admin.get(`/terms/${termId}/publication`)).body
    expect(status.publishedAt).toBeTruthy()
    expect(status.reportCards).toBe(3) // only students with results
    expect(status.job).toMatchObject({ status: 'done', progress: 3, total: 3 })
    const keys = await ctx.db.withSchool(school.id, (tx) => tx.selectFrom('studentReportCards').select('fileKey').execute())
    for (const k of keys) expect((await storage.get(k.fileKey))?.subarray(0, 5)).toEqual(new TextEncoder().encode('%PDF-'))

    // Publishing again regenerates the same cards rather than adding more.
    await admin.post(`/terms/${termId}/publish-results`)
    await run()
    expect((await admin.get(`/terms/${termId}/publication`)).body.reportCards).toBe(3)

    // The page says how many marks parents don't have yet, until it is published again.
    const changed = async () => (await admin.get(`/terms/${termId}/publication`)).body.changedMarks
    expect(await changed()).toBe(0)
    const [first, second] = (await admin.get(`/results?classId=${jhs1}`)).body as { id: string; subjectId: string; studentId: string }[]
    await teacher.save('result.save', { subjectId: first.subjectId, entries: [{ studentId: first.studentId, exam: 33 }] })
    await admin.delete(`/results/${second.id}`)
    expect(await changed()).toBe(2)
    await admin.post(`/terms/${termId}/publish-results`)
    await run()
    expect(await changed()).toBe(0)

    expect((await admin.post(`/terms/${termId}/unpublish-results`)).body.publishedAt).toBeNull()
    expect((await admin.get(`/terms/${termId}/publication`)).body.publishedAt).toBeNull()
  })
})
