// Background report jobs (Phase 7).
//
// A request adds a row to report_jobs (status queued). The worker takes the
// oldest job whose school has room (FOR UPDATE SKIP LOCKED, at most
// PER_SCHOOL running per school, so one big school can't hold up the others),
// builds the PDF with @sms/reports, puts it in file storage and marks it done.
//
// The worker runs inside the API process (Render's free plan has no free
// background workers); it can move to its own process later with
// RUN_REPORT_WORKER=false here and `pnpm --filter @sms/api worker` there.
import type { Database, Tx } from '@sms/db'
import { feeStatementsPdf } from '@sms/reports/fee-statements'
import { reportCardsPdf } from '@sms/reports/report-cards'
import { sql } from 'kysely'
import { dropOtherCards, keepCard, publishedCard, takeUnannounced } from './published-results.js'
import { noPush, pushToParentsOf, type Push } from './push.js'
import { loadFeeStatements, loadReportCards } from './report-data.js'
import type { FileStorage } from './storage.js'

export type ReportKind = 'report_cards' | 'fee_statements' | 'publish_report_cards'

/** Jobs one school may have running at once. */
export const PER_SCHOOL = 2
/** A running job not finished in this long is assumed lost (the process restarted) and tried again. */
const STALE_MS = 15 * 60_000
const MAX_ATTEMPTS = 3
/** Generated files are kept this long, then removed (they can be generated again). */
export const KEEP_FILES_DAYS = 7

export interface Job {
  id: string
  schoolId: string
  kind: ReportKind
  termId: string
  classId: string | null
  attempts: number
}

export async function enqueueReportJob(tx: Tx, job: { schoolId: string; kind: ReportKind; termId: string; classId?: string | null; requestedBy: string | null }) {
  return tx.insertInto('reportJobs')
    .values({ schoolId: job.schoolId, kind: job.kind, termId: job.termId, classId: job.classId ?? null, requestedBy: job.requestedBy })
    .returning(['id', 'kind', 'status', 'termId', 'classId', 'createdAt'])
    .executeTakeFirstOrThrow()
}

/** Takes the next job, fairly across schools, or null when there is none. */
export async function claimNextJob(db: Database, onlySchoolIds?: string[]): Promise<Job | null> {
  return db.withBypass(async (tx) => {
    // Jobs left running by a process that stopped go back in the queue (or fail after a few tries).
    await tx.updateTable('reportJobs')
      .set((eb) => ({ status: eb.case().when('attempts', '>=', MAX_ATTEMPTS).then('failed').else('queued').end(), error: 'Stopped before finishing' }))
      .where('status', '=', 'running').where('startedAt', '<', new Date(Date.now() - STALE_MS))
      .execute()
    const { rows } = await sql<Job>`
      update report_jobs set status = 'running', started_at = now(), attempts = attempts + 1, error = null
      where id = (
        select j.id from report_jobs j
        where j.status = 'queued' and j.deleted_at is null
          and (${onlySchoolIds ? sql`j.school_id in (${sql.join(onlySchoolIds)})` : sql`true`})
          and (select count(*) from report_jobs r where r.school_id = j.school_id and r.status = 'running') < ${PER_SCHOOL}
        order by (select count(*) from report_jobs r where r.school_id = j.school_id and r.status = 'running'), j.created_at
        limit 1
        for update skip locked
      )
      returning id, school_id as "schoolId", kind, term_id as "termId", class_id as "classId", attempts`.execute(tx)
    return rows[0] ?? null
  })
}

const pdfKey = (schoolId: string, name: string) => `schools/${schoolId}/${name}.pdf`
export const reportCardKey = (schoolId: string, termId: string, studentId: string) => `schools/${schoolId}/report-cards/${termId}/${studentId}.pdf`

/** Builds one job's output. Errors are recorded on the job, not thrown. */
export async function runJob(db: Database, storage: FileStorage, job: Job, push: Push = noPush): Promise<void> {
  const progress = (done: number, total: number) =>
    db.withBypass((tx) => tx.updateTable('reportJobs').set({ progress: done, total }).where('id', '=', job.id).execute())
  try {
    const names = await db.withSchool(job.schoolId, async (tx) => {
      const term = await tx.selectFrom('terms as t').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
        .select(['t.name', 'y.name as year']).where('t.id', '=', job.termId).executeTakeFirstOrThrow()
      const cls = job.classId ? await tx.selectFrom('classes').select('name').where('id', '=', job.classId).executeTakeFirst() : null
      return { term: `${term.name} ${term.year.replace('/', '-')}`, scope: cls?.name ?? 'All classes' }
    })

    if (job.kind === 'report_cards') {
      const cards = await db.withSchool(job.schoolId, (tx) => loadReportCards(tx, job.termId, { classId: job.classId }))
      if (cards.length === 0) throw new Error('There are no students to make report cards for.')
      await progress(0, cards.length)
      const pdf = reportCardsPdf(cards)
      await finish(`Report cards - ${names.scope} - ${names.term}`, pdf, cards.length)
    } else if (job.kind === 'fee_statements') {
      const statements = await db.withSchool(job.schoolId, (tx) => loadFeeStatements(tx, job.termId, job.classId))
      if (statements.length === 0) throw new Error('There are no invoices for this term yet. Bill the students from Billing first.')
      await progress(0, statements.length)
      const school = await db.withSchool(job.schoolId, (tx) => tx.selectFrom('schools').select('name').executeTakeFirstOrThrow())
      const pdf = feeStatementsPdf(school.name, statements)
      await finish(`Fee statements - ${names.scope} - ${names.term}`, pdf, statements.length)
    } else {
      // Publishing: one card per student who has results this term, kept for the parents' app.
      const withResults = await db.withSchool(job.schoolId, (tx) => tx.selectFrom('results').select('studentId').distinct()
        .where('termId', '=', job.termId).where('deletedAt', 'is', null).execute())
      const cards = await db.withSchool(job.schoolId, (tx) => loadReportCards(tx, job.termId, { studentIds: withResults.map((r) => r.studentId) }))
      await progress(0, cards.length)
      let done = 0
      for (const card of cards) {
        const key = reportCardKey(job.schoolId, job.termId, card.student.id)
        const pdf = reportCardsPdf([card])
        await storage.put(key, pdf, 'application/pdf')
        await db.withSchool(job.schoolId, (tx) => keepCard(tx, { schoolId: job.schoolId, studentId: card.student.id, termId: job.termId },
          publishedCard(card), { key, size: pdf.byteLength }))
        done++
        if (done % 20 === 0) await progress(done, cards.length)
      }
      await db.withSchool(job.schoolId, (tx) => dropOtherCards(tx, job.termId, cards.map((c) => c.student.id)))
      await db.withBypass((tx) => tx.updateTable('reportJobs')
        .set({ status: 'done', progress: done, total: cards.length, finishedAt: new Date() })
        .where('id', '=', job.id).execute())
      // Tell the parents (if the term is still published by now): of a first
      // card, or of a corrected one. Publishing again tells nobody else.
      const news = await db.withSchool(job.schoolId, async (tx) => {
        const term = await tx.selectFrom('terms as t').innerJoin('schools as s', 's.id', 't.schoolId')
          .select(['t.name', 's.name as schoolName']).where('t.id', '=', job.termId).where('t.resultsPublishedAt', 'is not', null).executeTakeFirst()
        return term && { ...term, to: await takeUnannounced(tx, job.termId) }
      })
      if (news) {
        const data = { screen: 'results', termId: job.termId }
        await pushToParentsOf(db, push, news.to.new, {
          title: `${news.schoolName}: results are out`,
          body: `${news.name} results and report cards are ready. Open the app to see them.`, data,
        })
        await pushToParentsOf(db, push, news.to.corrected, {
          title: `${news.schoolName}: results corrected`,
          body: `Your child’s ${news.name} results were corrected. Open the app to see the new report card.`, data,
        })
      }
    }
  } catch (err) {
    await db.withBypass((tx) => tx.updateTable('reportJobs')
      .set({ status: job.attempts >= MAX_ATTEMPTS || !(err instanceof TransientError) ? 'failed' : 'queued', error: (err as Error).message.slice(0, 500), finishedAt: new Date() })
      .where('id', '=', job.id).execute())
  }

  async function finish(fileName: string, pdf: Uint8Array, count: number) {
    const key = pdfKey(job.schoolId, `reports/${job.id}`)
    await storage.put(key, pdf, 'application/pdf').catch((err) => { throw new TransientError((err as Error).message) })
    await db.withBypass((tx) => tx.updateTable('reportJobs')
      .set({ status: 'done', progress: count, total: count, fileKey: key, fileName: `${fileName}.pdf`.replace(/[\\/:*?"<>|]+/g, '-'), fileSize: pdf.byteLength, finishedAt: new Date() })
      .where('id', '=', job.id).execute())
  }
}

/** A failure worth trying again (file storage briefly unreachable). */
class TransientError extends Error {}

/** Removes files of finished jobs older than KEEP_FILES_DAYS. */
export async function expireOldFiles(db: Database, storage: FileStorage): Promise<number> {
  const old = await db.withBypass((tx) => tx.selectFrom('reportJobs').select(['id', 'fileKey'])
    .where('status', '=', 'done').where('fileKey', 'is not', null)
    .where('finishedAt', '<', new Date(Date.now() - KEEP_FILES_DAYS * 86_400_000)).limit(200).execute())
  for (const job of old) {
    await storage.remove(job.fileKey!).catch(() => {})
    await db.withBypass((tx) => tx.updateTable('reportJobs').set({ status: 'expired', fileKey: null }).where('id', '=', job.id).execute())
  }
  return old.length
}

/** Takes and runs jobs until there are none left. Returns how many ran. */
export async function runPendingJobs(db: Database, storage: FileStorage, options: { limit?: number; onlySchoolIds?: string[]; push?: Push } = {}): Promise<number> {
  let ran = 0
  while (ran < (options.limit ?? Infinity)) {
    const job = await claimNextJob(db, options.onlySchoolIds)
    if (!job) break
    await runJob(db, storage, job, options.push)
    ran++
  }
  return ran
}

/**
 * Keeps `concurrency` runners taking jobs. They wait IDLE_MS between checks
 * when the queue is empty, and start at once when wake() is called (a request
 * just added a job in this process).
 */
export class ReportWorker {
  private stopped = false
  private sleepers = new Set<() => void>()
  private runners: Promise<void>[] = []
  private lastExpiry = 0

  constructor(
    private db: Database,
    private storage: FileStorage,
    private log: { error: (o: object, m: string) => void; info: (o: object, m: string) => void },
    private options: { concurrency?: number; idleMs?: number; push?: Push } = {},
  ) {}

  start() {
    const n = this.options.concurrency ?? 2
    for (let i = 0; i < n; i++) this.runners.push(this.loop())
    return this
  }

  wake() {
    for (const wakeUp of this.sleepers) wakeUp()
  }

  async stop() {
    this.stopped = true
    this.wake()
    await Promise.all(this.runners)
  }

  private async loop() {
    while (!this.stopped) {
      try {
        if (Date.now() - this.lastExpiry > 60 * 60_000) {
          this.lastExpiry = Date.now()
          const removed = await expireOldFiles(this.db, this.storage)
          if (removed) this.log.info({ removed }, 'old report files removed')
        }
        const job = await claimNextJob(this.db)
        if (job) {
          await runJob(this.db, this.storage, job, this.options.push)
          continue
        }
      } catch (err) {
        this.log.error({ err }, 'report worker error')
      }
      await this.sleep(this.options.idleMs ?? 30_000)
    }
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const done = () => { clearTimeout(timer); this.sleepers.delete(done); resolve() }
      const timer = setTimeout(done, ms)
      timer.unref?.()
      this.sleepers.add(done)
    })
  }
}
