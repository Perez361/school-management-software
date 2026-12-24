import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { badRequest } from '../lib/errors.js'
import { mustExist } from '../lib/queries.js'

export const promotionRoutes: FastifyPluginAsyncZod = async (app) => {
  // End of year: move a class's active students up, keep the ones repeating,
  // or graduate everyone (nextClassId = null, e.g. after Basic 9 / JHS 3).
  app.post('/promotions', {
    config: { access: 'promotion' },
    schema: {
      body: z.object({
        classId: z.uuid(),
        nextClassId: z.uuid().nullable(),
        repeatStudentIds: z.array(z.uuid()).max(500).default([]),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, nextClassId, repeatStudentIds } = request.body
      await mustExist(tx, 'classes', classId, 'Class')
      if (nextClassId) {
        if (nextClassId === classId) throw badRequest('Choose a different class to promote into')
        await mustExist(tx, 'classes', nextClassId, 'Next class')
      }
      const students = await tx.selectFrom('students').select('id')
        .where('classId', '=', classId).where('status', '=', 'active').where('deletedAt', 'is', null).execute()
      const repeat = new Set(repeatStudentIds)
      const moving = students.map((s) => s.id).filter((id) => !repeat.has(id))
      const repeated = students.length - moving.length

      if (moving.length > 0) {
        await tx.updateTable('students')
          // Ghana's time is UTC, so its days are UTC days.
          .set(nextClassId ? { classId: nextClassId } : { status: 'graduated', leftOn: new Date().toISOString().slice(0, 10) })
          .where('id', 'in', moving).execute()
      }
      const outcome = {
        promoted: nextClassId ? moving.length : 0,
        graduated: nextClassId ? 0 : moving.length,
        repeated,
      }
      await request.audit(tx, { action: 'class.promote', entity: 'classes', entityId: classId, data: { ...request.body, ...outcome } })
      return outcome
    }))
}
