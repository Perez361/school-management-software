// Fills the database with two demo schools for local development.
//
//   pnpm db:seed           add the demo schools (fails if they already exist)
//   pnpm db:seed --reset   delete the demo schools first, then add them again
//
// Only touches schools whose code starts with DEMO. Refuses to run when
// NODE_ENV=production. No login accounts are created: sign-in arrives with the
// API in Phase 2.
import { GES_SUBJECTS } from '@sms/shared/subjects'
import { createDb, type Tx } from '../src/index.js'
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

// Child tables first, so foreign keys never block the delete. audit_log is
// left out on purpose: nobody may delete from it, and the seed never writes to it.
const SCHOOL_TABLES = [
  'payments', 'invoice_lines', 'student_invoices', 'fee_items',
  'attendance', 'results', 'ca_score_entries',
  'students', 'staff', 'parents', 'class_subjects', 'subjects', 'classes',
  'terms', 'academic_years', 'devices', 'subscriptions', 'users',
] as const

async function deleteDemoSchools(tx: Tx) {
  const demo = await tx.selectFrom('schools').select('id').where('code', 'like', 'DEMO%').execute()
  const ids = demo.map((s) => s.id)
  if (ids.length === 0) return
  for (const table of SCHOOL_TABLES) {
    await tx.deleteFrom(table).where('school_id', 'in', ids).execute()
  }
  await tx.deleteFrom('schools').where('id', 'in', ids).execute()
  console.log(`Deleted ${ids.length} demo school(s).`)
}

async function seedSchool(tx: Tx, def: (typeof DEMO_SCHOOLS)[number], index: number) {
  const school = await tx.insertInto('schools')
    .values({ ...def, status: 'trial', report_next_term_name: 'Term 2', report_next_term_fee_minor: 150000 })
    .returning('id').executeTakeFirstOrThrow()
  const school_id = school.id

  const year = await tx.insertInto('academic_years')
    .values({ school_id, name: '2026/2027', starts_on: '2026-09-01', ends_on: '2027-07-31' })
    .returning('id').executeTakeFirstOrThrow()

  const terms = await tx.insertInto('terms')
    .values([
      { school_id, academic_year_id: year.id, name: 'Term 1', sequence: 1, starts_on: '2026-09-08', ends_on: '2026-12-18', is_current: true },
      { school_id, academic_year_id: year.id, name: 'Term 2', sequence: 2, starts_on: '2027-01-11', ends_on: '2027-04-09' },
      { school_id, academic_year_id: year.id, name: 'Term 3', sequence: 3, starts_on: '2027-04-26', ends_on: '2027-07-23' },
    ])
    .returning(['id', 'sequence']).execute()
  const term1 = terms.find((t) => t.sequence === 1)!.id

  const subjects = await tx.insertInto('subjects')
    .values(GES_SUBJECTS.map((s) => ({ school_id, ...s })))
    .returning(['id', 'code']).execute()

  const classes = await tx.insertInto('classes')
    .values([
      { school_id, name: 'Basic 7', level: 'JHS 1' },
      { school_id, name: 'Basic 8', level: 'JHS 2' },
      { school_id, name: 'Basic 9', level: 'JHS 3' },
    ])
    .returning(['id', 'name']).execute()

  await tx.insertInto('class_subjects')
    .values(classes.flatMap((c) => subjects.map((s) => ({ school_id, class_id: c.id, subject_id: s.id }))))
    .execute()

  const parents = await tx.insertInto('parents')
    .values([
      { school_id, name: 'Kwame Mensah', phone: `+23324000${index}001` },
      { school_id, name: 'Akosua Boateng', phone: `+23324000${index}002` },
    ])
    .returning('id').execute()

  await tx.insertInto('staff')
    .values([
      { school_id, staff_no: 'T001', name: 'Ama Owusu', job_title: 'Teacher', subject: 'Mathematics', class_id: classes[0].id },
      { school_id, staff_no: 'T002', name: 'Yaw Asante', job_title: 'Teacher', subject: 'English Language', class_id: classes[1].id },
      { school_id, staff_no: 'A001', name: 'Efua Darko', job_title: 'Bursar' },
    ])
    .execute()

  const students = await tx.insertInto('students')
    .values([
      { school_id, student_no: 'S0001', name: 'Kofi Mensah', gender: 'male', date_of_birth: '2013-03-14', class_id: classes[0].id, parent_id: parents[0].id },
      { school_id, student_no: 'S0002', name: 'Abena Mensah', gender: 'female', date_of_birth: '2012-07-02', class_id: classes[1].id, parent_id: parents[0].id },
      { school_id, student_no: 'S0003', name: 'Kwesi Boateng', gender: 'male', date_of_birth: '2011-11-21', class_id: classes[2].id, parent_id: parents[1].id },
      { school_id, student_no: 'S0004', name: 'Esi Boateng', gender: 'female', date_of_birth: '2013-01-30', class_id: classes[0].id, parent_id: parents[1].id },
    ])
    .returning(['id', 'class_id']).execute()

  const math = subjects.find((s) => s.code === 'MATH')!.id
  await tx.insertInto('ca_score_entries')
    .values(students.flatMap((st) => [
      { school_id, student_id: st.id, subject_id: math, term_id: term1, assessment_type: 'Class Test', score: 16, max_score: 20 },
      { school_id, student_id: st.id, subject_id: math, term_id: term1, assessment_type: 'Homework', score: 8.5, max_score: 10 },
    ]))
    .execute()

  await tx.insertInto('results')
    .values(students.map((st, i) => {
      const ca = 40 - i * 3
      const exam = 42 - i * 4
      const total = ca + exam
      return {
        school_id, student_id: st.id, subject_id: math, term_id: term1, class_id: st.class_id,
        ca, exam, total, grade: total >= 80 ? 'A' : total >= 70 ? 'B' : 'C',
      }
    }))
    .execute()

  await tx.insertInto('attendance')
    .values(students.map((st, i) => ({
      school_id, student_id: st.id, class_id: st.class_id, term_id: term1,
      date: '2026-09-08', status: i === 3 ? 'absent' : 'present',
    })))
    .execute()

  const tuition = await tx.insertInto('fee_items')
    .values({ school_id, term_id: term1, name: 'Tuition', amount_minor: 150000 })
    .returning(['id', 'name', 'amount_minor']).executeTakeFirstOrThrow()

  for (const [i, st] of students.entries()) {
    const invoice = await tx.insertInto('student_invoices')
      .values({ school_id, student_id: st.id, term_id: term1, invoice_no: `INV-2026-${String(i + 1).padStart(4, '0')}`, issued_at: new Date() })
      .returning('id').executeTakeFirstOrThrow()
    await tx.insertInto('invoice_lines')
      .values({ school_id, invoice_id: invoice.id, fee_item_id: tuition.id, description: tuition.name, amount_minor: tuition.amount_minor })
      .execute()
    if (i < 2) {
      await tx.insertInto('payments')
        .values({ school_id, student_id: st.id, invoice_id: invoice.id, amount_minor: i === 0 ? 150000 : 50000, method: 'cash', receipt_no: `RCT-${String(i + 1).padStart(5, '0')}` })
        .execute()
    }
  }

  console.log(`Seeded ${def.name} (${def.code}).`)
}

const db = createDb({ connectionString: process.env.DATABASE_URL_UNPOOLED!, max: 1 })
try {
  await db.withBypass(async (tx) => {
    if (reset) await deleteDemoSchools(tx)
    for (const [i, def] of DEMO_SCHOOLS.entries()) await seedSchool(tx, def, i + 1)
  })
} finally {
  await db.destroy()
}
