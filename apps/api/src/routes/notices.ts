// Notices from the school to parents: PTA meetings, events, emergencies.
// Administrators send them to the whole school or one class. Every notice
// goes to the parents' app (push notification); emergencies also go out by
// SMS, so parents without the app or data still get them.
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { mustExist } from '../lib/queries.js'
import { pushToParentsOf, type Push } from '../lib/push.js'
import type { Sms } from '../lib/sms.js'

export interface NoticeRouteOptions {
  db: Database
  push: Push
  sms: Sms | null
}

const KIND_LABEL = { general: 'Notice', pta: 'PTA meeting', event: 'Event', emergency: 'EMERGENCY' } as const

export const noticeRoutes: FastifyPluginAsyncZod<NoticeRouteOptions> = async (app, { db, push, sms }) => {
  const admins = { access: 'notices' as const }

  app.get('/notices', { config: admins }, async (request) =>
    request.withSchool((tx) => tx.selectFrom('notices as n')
      .leftJoin('classes as c', 'c.id', 'n.classId')
      .leftJoin('users as u', 'u.id', 'n.sentBy')
      .select(['n.id', 'n.kind', 'n.title', 'n.body', 'n.classId', 'c.name as className', 'u.name as sentByName',
        'n.pushSent', 'n.smsSent', 'n.smsFailed', 'n.createdAt'])
      .where('n.deletedAt', 'is', null).orderBy('n.createdAt', 'desc').limit(50).execute()))

  app.post('/notices', {
    config: admins,
    schema: {
      body: z.object({
        kind: z.enum(['general', 'pta', 'event', 'emergency']),
        title: z.string().trim().min(1).max(120),
        body: z.string().trim().min(1).max(2000),
        /** Leave out for every parent in the school. */
        classId: z.uuid().nullish(),
      }),
    },
  }, async (request, reply) => {
    const auth = request.staff()
    const { kind, title, body, classId } = request.body
    const { notice, studentIds, phones, schoolName } = await request.withSchool(async (tx) => {
      if (classId) await mustExist(tx, 'classes', classId, 'Class')
      const notice = await tx.insertInto('notices')
        .values({ schoolId: auth.schoolId, kind, title, body, classId: classId ?? null, sentBy: auth.userId })
        .returning('id').executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'notice.send', entity: 'notices', entityId: notice.id, data: { kind, classId: classId ?? null } })
      const school = await tx.selectFrom('schools').select('name').executeTakeFirstOrThrow()
      return { notice, schoolName: school.name, ...(await audience(tx, classId ?? null, kind === 'emergency')) }
    })

    // After the notice is saved: tell the parents.
    const pushSent = await pushToParentsOf(db, push, studentIds, {
      title: kind === 'emergency' ? `Emergency from ${schoolName}: ${title}` : `${schoolName}: ${title}`,
      body: body.length > 180 ? `${body.slice(0, 177)}…` : body,
      data: { screen: 'notices', noticeId: notice.id },
    })
    let smsSent = 0
    let smsFailed = 0
    if (kind === 'emergency') {
      if (sms) {
        const result = await sms.send(phones, `${KIND_LABEL.emergency} from ${schoolName}: ${title}. ${body}`.slice(0, 459))
        smsSent = result.sent
        smsFailed = result.failed
      } else {
        smsFailed = phones.length
      }
    }
    const saved = await request.withSchool((tx) => tx.updateTable('notices')
      .set({ pushSent, smsSent, smsFailed }).where('id', '=', notice.id)
      .returning(['id', 'kind', 'title', 'body', 'classId', 'pushSent', 'smsSent', 'smsFailed', 'createdAt'])
      .executeTakeFirstOrThrow())
    return reply.status(201).send({ ...saved, parentsReached: studentIds.length, smsAvailable: sms !== null })
  })
}

/** The active students a notice is for, and (for SMS) their parents' numbers, once each. */
async function audience(tx: Tx, classId: string | null, withPhones: boolean) {
  let students = tx.selectFrom('students').select('id').where('deletedAt', 'is', null).where('status', '=', 'active')
  if (classId) students = students.where('classId', '=', classId)
  const studentIds = (await students.execute()).map((s) => s.id)
  if (!withPhones || studentIds.length === 0) return { studentIds, phones: [] as string[] }
  const rows = await tx.selectFrom('students as s').innerJoin('parents as p', 'p.id', 's.parentId')
    .select(sql<string>`app.gh_phone(p.phone)`.as('phone')).distinct()
    .where('s.id', 'in', studentIds).where('p.deletedAt', 'is', null)
    .where(sql<boolean>`app.gh_phone(p.phone) is not null`)
    .execute()
  return { studentIds, phones: rows.map((r) => r.phone) }
}
