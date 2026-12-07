// Fills the database with two demo schools for local development, sized like a
// real Ghanaian basic school: KG 1 to JHS 3 (11 classes), about 20 students a
// class (220+ in all), a class teacher for every class, and a term of fees,
// assessments, results and attendance.
//
//   pnpm db:seed           add the demo schools (fails if they already exist)
//   pnpm db:seed --reset   delete the demo schools first, then add them again
//
// Only touches schools whose code starts with DEMO. Refuses to run when
// NODE_ENV=production. The data is made up but the same on every run.
//
// Each demo school gets an admin, a teacher and an accountant login, all with
// one password made fresh on every run. The logins are written to
// demo-logins.txt at the repo root (git ignores it), never printed.
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hash } from '@node-rs/argon2'
import { getGrade } from '@sms/shared/grades'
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
const YEAR = 2026 // the 2026/2027 academic year; student and invoice numbers use it

/** Same Argon2id settings as the API (apps/api/src/lib/passwords.ts). */
const hashPassword = (password: string) => hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 })

const adminEmail = (code: string) => `admin.${code.toLowerCase()}@example.com`

// The same classes the app offers (apps/desktop/lib/school-data.ts), with the
// age of a typical pupil and the term's tuition in cedis.
const CLASSES = [
  { name: 'KG 1', level: 'Kindergarten', age: 4, tuition: 900 },
  { name: 'KG 2', level: 'Kindergarten', age: 5, tuition: 900 },
  { name: 'Primary 1', level: 'Primary', age: 6, tuition: 1200 },
  { name: 'Primary 2', level: 'Primary', age: 7, tuition: 1200 },
  { name: 'Primary 3', level: 'Primary', age: 8, tuition: 1200 },
  { name: 'Primary 4', level: 'Primary', age: 9, tuition: 1200 },
  { name: 'Primary 5', level: 'Primary', age: 10, tuition: 1200 },
  { name: 'Primary 6', level: 'Primary', age: 11, tuition: 1200 },
  { name: 'JHS 1', level: 'JHS', age: 12, tuition: 1500 },
  { name: 'JHS 2', level: 'JHS', age: 13, tuition: 1500 },
  { name: 'JHS 3', level: 'JHS', age: 14, tuition: 1500 },
]

const BOYS = ['Kofi', 'Kwame', 'Kwabena', 'Kwaku', 'Yaw', 'Kwasi', 'Kojo', 'Kweku', 'Ebo', 'Fiifi', 'Nana', 'Elikem',
  'Selorm', 'Delali', 'Mawuli', 'Emmanuel', 'Daniel', 'Samuel', 'Michael', 'Joseph', 'Isaac', 'Prince', 'Richard',
  'Godfred', 'Bernard', 'Eric', 'Felix', 'Benjamin', 'Nii', 'Kpakpo']
const GIRLS = ['Ama', 'Akosua', 'Abena', 'Akua', 'Yaa', 'Afia', 'Esi', 'Adwoa', 'Efua', 'Araba', 'Adjoa', 'Aba', 'Dzifa',
  'Enyonam', 'Sena', 'Elikplim', 'Mary', 'Grace', 'Comfort', 'Gifty', 'Abigail', 'Priscilla', 'Mercy', 'Esther', 'Rita',
  'Joyce', 'Patience', 'Vida', 'Naa', 'Korkor']
const SURNAMES = ['Mensah', 'Boateng', 'Owusu', 'Asante', 'Darko', 'Osei', 'Agyeman', 'Appiah', 'Amoah', 'Addo', 'Ansah',
  'Acheampong', 'Frimpong', 'Kyei', 'Nkrumah', 'Quaye', 'Tetteh', 'Lamptey', 'Quartey', 'Ofori', 'Adjei', 'Sarpong',
  'Bonsu', 'Danquah', 'Gyamfi', 'Antwi', 'Yeboah', 'Ampofo', 'Kumi', 'Agbeko', 'Afriyie', 'Opoku', 'Badu', 'Nyarko',
  'Wiredu', 'Asamoah', 'Donkor', 'Fosu', 'Annan', 'Aidoo']
const TOWNS = ['Adenta', 'Madina', 'East Legon', 'Kasoa', 'Dansoman', 'Tema Community 25', 'Spintex', 'Achimota',
  'Haatso', 'Dome', 'Teshie', 'Lapaz']

/** A small seeded random generator, so every run makes the same school. */
function randomFrom(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    pick: <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)],
    chance: (p: number) => next() < p,
  }
}

const pad = (n: number, width: number) => String(n).padStart(width, '0')
const day = (y: number, m: number, d: number) => `${y}-${pad(m, 2)}-${pad(d, 2)}`
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n))

/** School days (Monday–Friday) between two dates, inclusive. */
function schoolDays(from: string, to: string): string[] {
  const days: string[] = []
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.push(d.toISOString().slice(0, 10))
  }
  return days
}

async function deleteDemoSchools(db: Database) {
  const demo = await db.withBypass((tx) =>
    tx.selectFrom('schools').select('id').where('code', 'like', 'DEMO%').execute())
  for (const { id } of demo) await purgeSchool(process.env.DATABASE_URL_UNPOOLED!, id)
  if (demo.length > 0) console.log(`Deleted ${demo.length} demo school(s).`)
}

async function seedSchool(tx: Tx, def: (typeof DEMO_SCHOOLS)[number], index: number, passwordHash: string) {
  const rnd = randomFrom(index * 7919)
  const trialEndsAt = new Date(Date.now() + TRIAL_DAYS * 86_400_000)
  const school = await tx.insertInto('schools')
    .values({
      ...def, status: 'trial', trialEndsAt, phone: `+23330${index}000100`, email: `office.${def.code.toLowerCase()}@example.com`,
      address: `${rnd.pick(TOWNS)}, Accra`, reportNextTermName: 'Term 2', reportNextTermFeeMinor: 150000,
    })
    .returning('id').executeTakeFirstOrThrow()
  const schoolId = school.id

  const trialPlan = await tx.selectFrom('plans').select('id').where('isTrial', '=', true).executeTakeFirstOrThrow()
  await tx.insertInto('subscriptions')
    .values({ schoolId, planId: trialPlan.id, status: 'trialing', currentPeriodEnd: trialEndsAt })
    .execute()

  // ── Calendar, subjects, classes ─────────────────────────────────────────
  const year = await tx.insertInto('academicYears')
    .values({ schoolId, name: `${YEAR}/${YEAR + 1}`, startsOn: `${YEAR}-09-01`, endsOn: `${YEAR + 1}-07-31` })
    .returning('id').executeTakeFirstOrThrow()
  const terms = await tx.insertInto('terms')
    .values([
      { schoolId, academicYearId: year.id, name: 'Term 1', sequence: 1, startsOn: `${YEAR}-09-08`, endsOn: `${YEAR}-12-18`, isCurrent: true },
      { schoolId, academicYearId: year.id, name: 'Term 2', sequence: 2, startsOn: `${YEAR + 1}-01-11`, endsOn: `${YEAR + 1}-04-09` },
      { schoolId, academicYearId: year.id, name: 'Term 3', sequence: 3, startsOn: `${YEAR + 1}-04-26`, endsOn: `${YEAR + 1}-07-23` },
    ])
    .returning(['id', 'sequence']).execute()
  const term1 = terms.find((t) => t.sequence === 1)!.id

  const subjects = await tx.insertInto('subjects')
    .values(GES_SUBJECTS.map((s) => ({ schoolId, ...s })))
    .returning(['id', 'code']).execute()
  const core = ['ENG', 'MATH', 'SCI', 'SOC'].map((code) => subjects.find((s) => s.code === code)!.id)

  const classes = await tx.insertInto('classes')
    .values(CLASSES.map((c) => ({ schoolId, name: c.name, level: c.level })))
    .returning(['id', 'name']).execute()
  const classInfo = (classId: string) => CLASSES[classes.findIndex((c) => c.id === classId)]

  await tx.insertInto('classSubjects')
    .values(classes.flatMap((c) => subjects.map((s) => ({ schoolId, classId: c.id, subjectId: s.id }))))
    .execute()

  // ── Staff: a class teacher for every class, subject teachers, office ──────
  const teacher = (no: number, name: string, classId: string | null, subject: string | null) => ({
    schoolId, staffNo: `T${pad(no, 3)}`, name, jobTitle: classId ? 'Class Teacher' : 'Subject Teacher', subject, classId,
    phone: `+23324${index}${pad(no, 6)}`,
  })
  const staffRows = [
    ...classes.map((c, i) => teacher(i + 1,
      i === 0 ? 'Ama Owusu' : `${rnd.chance(0.6) ? rnd.pick(GIRLS) : rnd.pick(BOYS)} ${rnd.pick(SURNAMES)}`,
      c.id, classInfo(c.id).level === 'JHS' ? null : 'All subjects')),
    teacher(classes.length + 1, `${rnd.pick(BOYS)} ${rnd.pick(SURNAMES)}`, null, 'Mathematics'),
    teacher(classes.length + 2, `${rnd.pick(GIRLS)} ${rnd.pick(SURNAMES)}`, null, 'Integrated Science'),
    teacher(classes.length + 3, `${rnd.pick(BOYS)} ${rnd.pick(SURNAMES)}`, null, 'French'),
    { schoolId, staffNo: 'H001', name: `${rnd.pick(BOYS)} ${rnd.pick(SURNAMES)}`, jobTitle: 'Headteacher', subject: null, classId: null, phone: `+23324${index}000900` },
    { schoolId, staffNo: 'A001', name: 'Efua Darko', jobTitle: 'Bursar', subject: null, classId: null, phone: `+23324${index}000901` },
  ]
  const staff = await tx.insertInto('staff').values(staffRows).returning(['id', 'staffNo', 'name']).execute()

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

  // ── Students and their parents (brothers and sisters share a parent) ─────
  const parentRows: { schoolId: string; name: string; phone: string; address: string; surname: string }[] = []
  const studentRows: { schoolId: string; studentNo: string; name: string; gender: string; dateOfBirth: string;
    classId: string; parentIndex: number; admittedOn: string; address: string }[] = []
  for (const c of classes) {
    const info = classInfo(c.id)
    const size = rnd.int(18, 24)
    for (let k = 0; k < size; k++) {
      const gender = rnd.chance(0.5) ? 'male' : 'female'
      let parentIndex: number
      if (parentRows.length > 10 && rnd.chance(0.2)) {
        parentIndex = rnd.int(0, parentRows.length - 1)
      } else {
        const surname = rnd.pick(SURNAMES)
        parentIndex = parentRows.push({
          schoolId, surname,
          name: `${rnd.chance(0.55) ? rnd.pick(GIRLS) : rnd.pick(BOYS)} ${surname}`,
          phone: `+23320${index}${pad(parentRows.length + 1, 6)}`,
          address: `${rnd.pick(TOWNS)}, Accra`,
        }) - 1
      }
      const parent = parentRows[parentIndex]
      studentRows.push({
        schoolId,
        studentNo: `${def.code}-${YEAR}-${pad(studentRows.length + 1, 4)}`,
        name: `${gender === 'male' ? rnd.pick(BOYS) : rnd.pick(GIRLS)} ${parent.surname}`,
        gender,
        dateOfBirth: day(YEAR - info.age - (rnd.chance(0.4) ? 1 : 0), rnd.int(1, 12), rnd.int(1, 28)),
        classId: c.id,
        parentIndex,
        admittedOn: `${YEAR}-09-01`,
        address: parent.address,
      })
    }
  }
  const parents = await tx.insertInto('parents')
    .values(parentRows.map(({ surname: _surname, ...p }) => p))
    .returning('id').execute()
  const students = await tx.insertInto('students')
    .values(studentRows.map(({ parentIndex, ...s }) => ({ ...s, parentId: parents[parentIndex].id })))
    .returning(['id', 'classId']).execute()

  // ── Term 1 assessments and results in the four core subjects ─────────────
  // Each pupil has an ability level, so their marks hang together across subjects.
  const ability = new Map(students.map((s) => [s.id, 0.35 + rnd.next() * 0.6]))
  const mark = (studentId: string) => clamp(ability.get(studentId)! + (rnd.next() - 0.5) * 0.25, 0.05, 1)

  await tx.insertInto('caScoreEntries')
    .values(students.flatMap((st) => core.flatMap((subjectId) => [
      { schoolId, studentId: st.id, subjectId, termId: term1, assessmentType: 'Class Test', score: Math.round(mark(st.id) * 20), maxScore: 20 },
      { schoolId, studentId: st.id, subjectId, termId: term1, assessmentType: 'Homework', score: Math.round(mark(st.id) * 10), maxScore: 10 },
    ])))
    .execute()

  // As the app grades (apps/api/src/routes/assessment.ts): CA out of 50, the
  // exam entered out of 100 and counted at half, total out of 100.
  await tx.insertInto('results')
    .values(students.flatMap((st) => core.map((subjectId) => {
      const ca = Math.round(mark(st.id) * 50)
      const exam = Math.round(mark(st.id) * 100)
      const total = ca + exam / 2
      return { schoolId, studentId: st.id, subjectId, termId: term1, classId: st.classId, ca, exam, total, grade: getGrade(total) }
    })))
    .execute()

  // ── Attendance for the last two weeks of term ────────────────────────────
  const days = schoolDays(`${YEAR}-11-23`, `${YEAR}-12-04`)
  await tx.insertInto('attendance')
    .values(students.flatMap((st) => days.map((date) => {
      const roll = rnd.next()
      const status = roll < 0.9 ? 'present' : roll < 0.94 ? 'late' : roll < 0.99 ? 'absent' : 'excused'
      return { schoolId, studentId: st.id, classId: st.classId, termId: term1, date, status }
    })))
    .execute()

  // ── Fees: tuition by level plus levies, one invoice per pupil, payments ──
  const tuitionItems = await tx.insertInto('feeItems')
    .values(classes.map((c) => ({ schoolId, termId: term1, classId: c.id, name: `Tuition (${c.name})`, amountMinor: classInfo(c.id).tuition * 100 })))
    .returning(['id', 'classId', 'name', 'amountMinor']).execute()
  const levies = await tx.insertInto('feeItems')
    .values([
      { schoolId, termId: term1, name: 'PTA Levy', amountMinor: 5000 },
      { schoolId, termId: term1, name: 'Sports & Culture', amountMinor: 3000 },
    ])
    .returning(['id', 'name', 'amountMinor']).execute()

  const invoices = await tx.insertInto('studentInvoices')
    .values(students.map((st, i) => ({
      schoolId, studentId: st.id, termId: term1, invoiceNo: `INV-${YEAR}-${pad(i + 1, 5)}`,
      issuedAt: new Date(`${YEAR}-09-08T09:00:00Z`), dueOn: `${YEAR}-10-09`,
    })))
    .returning(['id', 'studentId']).execute()
  const classOf = new Map(students.map((s) => [s.id, s.classId]))

  const lines = invoices.flatMap((inv) => {
    const tuition = tuitionItems.find((f) => f.classId === classOf.get(inv.studentId))!
    return [tuition, ...levies].map((f) => ({ schoolId, invoiceId: inv.id, feeItemId: f.id, description: f.name, amountMinor: f.amountMinor }))
  })
  await tx.insertInto('invoiceLines').values(lines).execute()

  // About half have paid in full, a quarter in part, the rest not yet.
  const owed = new Map<string, number>()
  for (const l of lines) owed.set(l.invoiceId, (owed.get(l.invoiceId) ?? 0) + l.amountMinor)
  const methods = ['cash', 'cash', 'mobile_money', 'mobile_money', 'bank_transfer'] as const
  const payments: { schoolId: string; studentId: string; invoiceId: string; amountMinor: number; method: string; receiptNo: string; paidAt: Date }[] = []
  for (const inv of invoices) {
    const total = owed.get(inv.id)!
    const roll = rnd.next()
    const amount = roll < 0.5 ? total : roll < 0.75 ? Math.round((total * rnd.int(2, 7)) / 10 / 100) * 100 : 0
    if (amount <= 0) continue
    payments.push({
      schoolId, studentId: inv.studentId, invoiceId: inv.id, amountMinor: amount, method: rnd.pick(methods),
      receiptNo: `RCT-${pad(payments.length + 1, 6)}`,
      paidAt: new Date(`${day(YEAR, rnd.int(9, 11), rnd.int(1, 28))}T${pad(rnd.int(8, 15), 2)}:${pad(rnd.int(0, 59), 2)}:00Z`),
    })
  }
  if (payments.length > 0) await tx.insertInto('payments').values(payments).execute()

  // Numbers the app hands out next carry on after the seeded ones.
  await tx.insertInto('schoolCounters')
    .values([
      { schoolId, name: `student:${YEAR}`, value: students.length },
      { schoolId, name: `invoice:${YEAR}`, value: invoices.length },
      { schoolId, name: 'receipt', value: payments.length },
    ])
    .execute()

  console.log(`Seeded ${def.name} (${def.code}): ${classes.length} classes, ${students.length} students, `
    + `${staff.length} staff, ${parents.length} parents, ${payments.length} payments.`)

  // For trying the parents' app: the parent with the most children.
  const kids = new Map<number, string[]>()
  studentRows.forEach((s) => kids.set(s.parentIndex, [...(kids.get(s.parentIndex) ?? []), s.name]))
  const [best, names] = [...kids.entries()].sort((a, b) => b[1].length - a[1].length)[0]
  return { code: def.code, parentName: parentRows[best].name, parentPhone: parentRows[best].phone, children: names }
}

type DemoParent = Awaited<ReturnType<typeof seedSchool>>

/** 233201000004 -> "020 100 0004" */
const localPhone = (p: string) => {
  const d = p.replace(/\D/g, '').replace(/^233/, '0')
  return `${d.slice(0, 3)} ${d.slice(3, 6)} ${d.slice(6)}`
}

function writeLogins(password: string, parents: DemoParent[]) {
  const lines = [
    'Demo logins for the DEV database only (made by `pnpm db:seed`; a new password every run).',
    'Run the API locally against dev (`pnpm --filter @sms/api dev`), then the app (`pnpm tauri:dev`).',
    '',
    `Password for every account below: ${password}`,
    '',
    ...DEMO_SCHOOLS.flatMap((s) => [
      `${s.name} (school code ${s.code})`,
      `  Admin Login:  email ${adminEmail(s.code)}`,
      `  Staff Login:  school code ${s.code}, staff ID T001 (teacher, Ama Owusu, class teacher of KG 1)`,
      `  Staff Login:  school code ${s.code}, staff ID A001 (accountant, Efua Darko)`,
      ...parents.filter((p) => p.code === s.code).map((p) =>
        `  Parents' app: phone ${localPhone(p.parentPhone)} (${p.parentName}; ${p.children.length} children: ${p.children.join(', ')})`),
      '',
    ]),
    'Parents sign in with their phone and a code. Without an Arkesel key the code is not texted:',
    'it is printed in the API terminal ("SMS (not sent: no Arkesel key set)"). Results show in the',
    'app once an admin publishes them (desktop: Reports, then Publish results to parents).',
    '',
  ]
  writeFileSync(LOGINS_FILE, lines.join('\n'), 'utf8')
}

const password = `Demo-${randomBytes(9).toString('base64url')}`
const passwordHash = await hashPassword(password)
const db = createDb({ connectionString: process.env.DATABASE_URL_UNPOOLED!, max: 1 })
try {
  if (reset) await deleteDemoSchools(db)
  const parents: DemoParent[] = []
  await db.withBypass(async (tx) => {
    for (const [i, def] of DEMO_SCHOOLS.entries()) parents.push(await seedSchool(tx, def, i + 1, passwordHash))
  })
  writeLogins(password, parents)
  console.log(`Logins written to ${LOGINS_FILE}`)
} finally {
  await db.destroy()
}
