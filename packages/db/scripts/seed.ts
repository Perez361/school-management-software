// Fills the database with two demo schools for local development.
//
//   pnpm db:seed           add the demo schools (fails if they already exist)
//   pnpm db:seed --reset   delete the demo schools first, then add them again
//
// Only touches schools whose code starts with DEMO. Refuses to run when
// NODE_ENV=production. No login accounts are created: sign-in arrives with the
// API in Phase 2.
import { GES_SUBJECTS } from '@sms/shared/subjects'
import { createDb, type Database, type Tx } from '../src/index.js'
import { purgeSchool } from '../src/admin.js'
import { loadEnv } from '../src/env.js'

loadEnv()
if (process.env.NODE_ENV === 'production') {
  console.error('Refusing to seed: NODE_ENV is production.')
  process.exit(1)
}
const reset = process.argv.includes('--reset')

const DEMO_SCHOOLS = [
  { code: 'DEMO1', name: 'Demo Basic School', motto: 'Knowledge is light' },
  { code: 'DEMO2', name: 'Sample Academy', motto: 'Excellence in all things' },
]

async function deleteDemoSchools(db: Database) {
  const demo = await db.withBypass((tx) =>
    tx.selectFrom('schools').select('id').where('code', 'like', 'DEMO%').execute())
  for (const { id } of demo) await purgeSchool(process.env.DATABASE_URL_UNPOOLED!, id)
  if (demo.length > 0) console.log(`Deleted ${demo.length} demo school(s).`)
}

async function seedSchool(tx: Tx, def: (typeof DEMO_SCHOOLS)[number], index: number) {
  const school = await tx.insertInto('schools')
    .values({ ...def, status: 'trial', reportNextTermName: 'Term 2', reportNextTermFeeMinor: 150000 })
    .returning('id').executeTakeFirstOrThrow()
  const schoolId = school.id

  const year = await tx.insertInto('academicYears')
    .values({ schoolId, name: '2026/2027', startsOn: '2026-09-01', endsOn: '2027-07-31' })
    .returning('id').executeTakeFirstOrThrow()

  const terms = await tx.insertInto('terms')
    .values([
      { schoolId, academicYearId: year.id, name: 'Term 1', sequence: 1, startsOn: '2026-09-08', endsOn: '2026-12-18', isCurrent: true },
      { schoolId, academicYearId: year.id, name: 'Term 2', sequence: 2, startsOn: '2027-01-11', endsOn: '2027-04-09' },
      { schoolId, academicYearId: year.id, name: 'Term 3', sequence: 3, startsOn: '2027-04-26', endsOn: '2027-07-23' },
    ])
    .returning(['id', 'sequence']).execute()
  const term1 = terms.find((t) => t.sequence === 1)!.id

  const subjects = await tx.insertInto('subjects')
    .values(GES_SUBJECTS.map((s) => ({ schoolId, ...s })))
    .returning(['id', 'code']).execute()

  const classes = await tx.insertInto('classes')
    .values([
      { schoolId, name: 'Basic 7', level: 'JHS 1' },
      { schoolId, name: 'Basic 8', level: 'JHS 2' },
      { schoolId, name: 'Basic 9', level: 'JHS 3' },
    ])
    .returning(['id', 'name']).execute()

  await tx.insertInto('classSubjects')
    .values(classes.flatMap((c) => subjects.map((s) => ({ schoolId, classId: c.id, subjectId: s.id }))))
    .execute()

  const parents = await tx.insertInto('parents')
    .values([
      { schoolId, name: 'Kwame Mensah', phone: `+23324000${index}001` },
      { schoolId, name: 'Akosua Boateng', phone: `+23324000${index}002` },
    ])
    .returning('id').execute()

  await tx.insertInto('staff')
    .values([
      { schoolId, staffNo: 'T001', name: 'Ama Owusu', jobTitle: 'Teacher', subject: 'Mathematics', classId: classes[0].id },
      { schoolId, staffNo: 'T002', name: 'Yaw Asante', jobTitle: 'Teacher', subject: 'English Language', classId: classes[1].id },
      { schoolId, staffNo: 'A001', name: 'Efua Darko', jobTitle: 'Bursar' },
    ])
    .execute()

  const students = await tx.insertInto('students')
    .values([
      { schoolId, studentNo: 'S0001', name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2013-03-14', classId: classes[0].id, parentId: parents[0].id },
      { schoolId, studentNo: 'S0002', name: 'Abena Mensah', gender: 'female', dateOfBirth: '2012-07-02', classId: classes[1].id, parentId: parents[0].id },
      { schoolId, studentNo: 'S0003', name: 'Kwesi Boateng', gender: 'male', dateOfBirth: '2011-11-21', classId: classes[2].id, parentId: parents[1].id },
      { schoolId, studentNo: 'S0004', name: 'Esi Boateng', gender: 'female', dateOfBirth: '2013-01-30', classId: classes[0].id, parentId: parents[1].id },
    ])
    .returning(['id', 'classId']).execute()

  const math = subjects.find((s) => s.code === 'MATH')!.id
  await tx.insertInto('caScoreEntries')
    .values(students.flatMap((st) => [
      { schoolId, studentId: st.id, subjectId: math, termId: term1, assessmentType: 'Class Test', score: 16, maxScore: 20 },
      { schoolId, studentId: st.id, subjectId: math, termId: term1, assessmentType: 'Homework', score: 8.5, maxScore: 10 },
    ]))
    .execute()

  await tx.insertInto('results')
    .values(students.map((st, i) => {
      const ca = 40 - i * 3
      const exam = 42 - i * 4
      const total = ca + exam
      return {
        schoolId, studentId: st.id, subjectId: math, termId: term1, classId: st.classId,
        ca, exam, total, grade: total >= 80 ? 'A' : total >= 70 ? 'B' : 'C',
      }
    }))
    .execute()

  await tx.insertInto('attendance')
    .values(students.map((st, i) => ({
      schoolId, studentId: st.id, classId: st.classId, termId: term1,
      date: '2026-09-08', status: i === 3 ? 'absent' : 'present',
    })))
    .execute()

  const tuition = await tx.insertInto('feeItems')
    .values({ schoolId, termId: term1, name: 'Tuition', amountMinor: 150000 })
    .returning(['id', 'name', 'amountMinor']).executeTakeFirstOrThrow()

  for (const [i, st] of students.entries()) {
    const invoice = await tx.insertInto('studentInvoices')
      .values({ schoolId, studentId: st.id, termId: term1, invoiceNo: `INV-2026-${String(i + 1).padStart(4, '0')}`, issuedAt: new Date() })
      .returning('id').executeTakeFirstOrThrow()
    await tx.insertInto('invoiceLines')
      .values({ schoolId, invoiceId: invoice.id, feeItemId: tuition.id, description: tuition.name, amountMinor: tuition.amountMinor })
      .execute()
    if (i < 2) {
      await tx.insertInto('payments')
        .values({ schoolId, studentId: st.id, invoiceId: invoice.id, amountMinor: i === 0 ? 150000 : 50000, method: 'cash', receiptNo: `RCT-${String(i + 1).padStart(5, '0')}` })
        .execute()
    }
  }

  console.log(`Seeded ${def.name} (${def.code}).`)
}

const db = createDb({ connectionString: process.env.DATABASE_URL_UNPOOLED!, max: 1 })
try {
  if (reset) await deleteDemoSchools(db)
  await db.withBypass(async (tx) => {
    for (const [i, def] of DEMO_SCHOOLS.entries()) await seedSchool(tx, def, i + 1)
  })
} finally {
  await db.destroy()
}
