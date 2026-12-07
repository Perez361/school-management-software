// Fills the database with two demo schools for local development.
//
//   pnpm db:seed           add the demo schools (fails if they already exist)
//   pnpm db:seed --reset   delete the demo schools first, then add them again
//
// Only touches schools whose code starts with DEMO. Refuses to run when
// NODE_ENV=production.
//
// Each demo school gets an admin, a teacher and an accountant login, all with
// one password made fresh on every run. The logins are written to
// demo-logins.txt at the repo root (git ignores it), never printed.
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hash } from '@node-rs/argon2'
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

const LOGINS_FILE = fileURLToPath(new URL('../../../demo-logins.txt', import.meta.url))
const TRIAL_DAYS = 30

/** Same Argon2id settings as the API (apps/api/src/lib/passwords.ts). */
const hashPassword = (password: string) => hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 })

const adminEmail = (code: string) => `admin.${code.toLowerCase()}@example.com`

async function deleteDemoSchools(db: Database) {
  const demo = await db.withBypass((tx) =>
    tx.selectFrom('schools').select('id').where('code', 'like', 'DEMO%').execute())
  for (const { id } of demo) await purgeSchool(process.env.DATABASE_URL_UNPOOLED!, id)
  if (demo.length > 0) console.log(`Deleted ${demo.length} demo school(s).`)
}

async function seedSchool(tx: Tx, def: (typeof DEMO_SCHOOLS)[number], index: number, passwordHash: string) {
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000)
  const school = await tx.insertInto('schools')
    .values({ ...def, status: 'trial', trialEndsAt, reportNextTermName: 'Term 2', reportNextTermFeeMinor: 150000 })
    .returning('id').executeTakeFirstOrThrow()
  const schoolId = school.id

  const trialPlan = await tx.selectFrom('plans').select('id').where('isTrial', '=', true).executeTakeFirstOrThrow()
  await tx.insertInto('subscriptions')
    .values({ schoolId, planId: trialPlan.id, status: 'trialing', currentPeriodEnd: trialEndsAt })
    .execute()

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

  const staff = await tx.insertInto('staff')
    .values([
      { schoolId, staffNo: 'T001', name: 'Ama Owusu', jobTitle: 'Teacher', subject: 'Mathematics', classId: classes[0].id },
      { schoolId, staffNo: 'T002', name: 'Yaw Asante', jobTitle: 'Teacher', subject: 'English Language', classId: classes[1].id },
      { schoolId, staffNo: 'A001', name: 'Efua Darko', jobTitle: 'Bursar' },
    ])
    .returning(['id', 'staffNo', 'name']).execute()

  // Logins: the admin signs in by email; the teacher and bursar with school code + staff ID.
  await tx.insertInto('users')
    .values({ schoolId, role: 'school_admin', name: 'Demo Admin', email: adminEmail(def.code), passwordHash })
    .execute()
  for (const [staffNo, role] of [['T001', 'teacher'], ['A001', 'accountant']] as const) {
    const member = staff.find((s) => s.staffNo === staffNo)!
    const user = await tx.insertInto('users')
      .values({ schoolId, role, name: member.name, passwordHash })
      .returning('id').executeTakeFirstOrThrow()
    await tx.updateTable('staff').set({ userId: user.id }).where('id', '=', member.id).execute()
  }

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

function writeLogins(password: string) {
  const lines = [
    'Demo logins for the DEV database only (made by `pnpm db:seed`; a new password every run).',
    'Run the API locally against dev (`pnpm --filter @sms/api dev`), then the app (`pnpm tauri:dev`).',
    '',
    `Password for every account below: ${password}`,
    '',
    ...DEMO_SCHOOLS.flatMap((s) => [
      `${s.name} (school code ${s.code})`,
      `  Admin Login:  email ${adminEmail(s.code)}`,
      `  Staff Login:  school code ${s.code}, staff ID T001 (teacher, Ama Owusu)`,
      `  Staff Login:  school code ${s.code}, staff ID A001 (accountant, Efua Darko)`,
      '',
    ]),
  ]
  writeFileSync(LOGINS_FILE, lines.join('\n'), 'utf8')
}

const password = `Demo-${randomBytes(9).toString('base64url')}`
const passwordHash = await hashPassword(password)
const db = createDb({ connectionString: process.env.DATABASE_URL_UNPOOLED!, max: 1 })
try {
  if (reset) await deleteDemoSchools(db)
  await db.withBypass(async (tx) => {
    for (const [i, def] of DEMO_SCHOOLS.entries()) await seedSchool(tx, def, i + 1, passwordHash)
  })
  writeLogins(password)
  console.log(`Logins written to ${LOGINS_FILE}`)
} finally {
  await db.destroy()
}
