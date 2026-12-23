/**
 * lib/api.ts: every call the desktop app makes to the platform API.
 * Shapes match the server (see docs/api.md). IDs are UUID strings, money is in
 * pesewas (fields ending `Minor`), dates are 'YYYY-MM-DD'. Leaving out
 * `termId` means the school's current term.
 */
import type { CheckoutAnswer } from '@sms/shared/checkout'
import { ApiError, cachedGet, currentSession, downloadFile, query, request } from './http'
import { now } from './offline/clock'
import { pushChanges, save, sendNow, syncState } from './offline/outbox'
import {
  filterStudents, overlayAttendance, overlayCAEntries, overlayInvoiceDetail, overlayInvoices,
  overlayParents, overlayResults, overlayStudents, PENDING_NUMBER,
} from './offline/overlay'

export { ApiError } from './http'

const get = <T>(path: string) => request<T>('GET', path)
const post = <T>(path: string, body: unknown = {}) => request<T>('POST', path, body)
const put = <T>(path: string, body: unknown) => request<T>('PUT', path, body)
const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, body)
const del = (path: string) => request<void>('DELETE', path)

// ── Types ────────────────────────────────────────────────────────────────────

export type StudentStatus = 'active' | 'graduated' | 'transferred' | 'withdrawn'
export type AttendanceStatus = 'present' | 'absent' | 'late' | 'excused'
export type StaffRole = 'school_admin' | 'teacher' | 'accountant'
export type PaymentMethod = 'cash' | 'mobile_money' | 'bank_transfer' | 'cheque' | 'other'

export interface TermSummary {
  id: string
  name: string
  sequence: number
  startsOn: string | null
  endsOn: string | null
  academicYearId: string
  academicYearName: string
}

export interface School {
  id: string
  code: string
  name: string
  motto: string | null
  address: string | null
  phone: string | null
  email: string | null
  logoUrl: string | null
  timezone: string
  currency: string
  status: string
  trialEndsAt: string | null
  reportNextTermName: string | null
  reportNextTermFeeMinor: number
  currentTerm: TermSummary | null
}

export interface Term {
  id: string
  academicYearId: string
  name: string
  sequence: number
  startsOn: string | null
  endsOn: string | null
  isCurrent: boolean
}

export interface AcademicYear {
  id: string
  name: string
  startsOn: string | null
  endsOn: string | null
  terms: Term[]
}

export interface Subject { id: string; name: string; code: string }

export interface Class {
  id: string
  name: string
  level: string
  section: string | null
  studentCount: number
  classTeachers: { id: string; name: string }[]
  subjects: Subject[]
}

export interface Parent {
  id: string
  name: string
  phone: string
  email: string | null
  address: string | null
  photoUrl: string | null
  studentCount?: number
}

export interface ParentDetail extends Parent {
  students: { id: string; studentNo: string; name: string; status: StudentStatus; classId: string; className: string }[]
}

export interface Staff {
  id: string
  staffNo: string
  name: string
  jobTitle: string
  phone: string | null
  email: string | null
  subject: string | null
  classId: string | null
  className?: string | null
  userId: string | null
  loginRole?: StaffRole | null
  loginStatus?: 'active' | 'disabled' | null
}

export interface Student {
  id: string
  studentNo: string
  name: string
  gender: 'male' | 'female'
  dateOfBirth: string
  phone: string | null
  address: string | null
  photoUrl: string | null
  status: StudentStatus
  admittedOn: string
  createdAt: string
  classId: string
  className: string
  parentId: string | null
  parentName: string | null
  parentPhone: string | null
  parentEmail: string | null
}

export interface AppUser {
  id: string
  name: string
  email: string | null
  role: StaffRole
  appRole: 'admin' | 'teacher' | 'accountant' | null
  status: 'active' | 'disabled'
  lastLoginAt: string | null
  createdAt: string
  staffId: string | null
  staffNo: string | null
}

export interface Device {
  id: string
  name: string
  platform: string
  appVersion: string | null
  lastSeenAt: string | null
  revokedAt: string | null
  createdAt: string
  activatedByName: string | null
}

export interface CAEntry {
  id: string
  studentId: string
  studentName: string
  studentNo: string
  classId: string
  subjectId: string
  subjectName: string
  termId: string
  assessmentType: string
  score: number
  maxScore: number
  createdAt: string
}

export interface CAScore {
  studentId: string
  studentName: string
  studentNo: string
  classId: string
  subjectId: string
  termId: string
  /** Out of 50. */
  caTotal: number
  entryCount: number
}

export interface Result {
  id: string
  studentId: string
  studentName: string
  studentNo: string
  subjectId: string
  subjectName: string
  subjectCode: string
  classId: string
  className: string
  termId: string
  termName: string
  termSequence: number
  academicYearName: string
  ca: number
  exam: number
  total: number
  grade: string
  remark: string | null
}

export interface AttendanceRow {
  studentId: string
  studentName: string
  studentNo: string
  id: string | null
  status: AttendanceStatus | null
}

export interface AttendanceCounts {
  totalDays: number
  present: number
  absent: number
  late: number
  excused: number
}

export interface ClassAttendanceRow extends AttendanceCounts {
  studentId: string
  studentName: string
  studentNo: string
}

export interface FeeItem {
  id: string
  name: string
  amountMinor: number
  termId: string
  classId: string | null
  className?: string | null
  isActive: boolean
}

export interface Invoice {
  id: string
  invoiceNo: string
  status: 'draft' | 'issued' | 'void'
  issuedAt: string | null
  dueOn: string | null
  notes: string | null
  termId: string
  termName: string
  studentId: string
  studentName: string
  studentNo: string
  classId: string
  className: string
  totalMinor: number
  paidMinor: number
  balanceMinor: number
}

export interface Payment {
  id: string
  receiptNo: string | null
  studentId: string
  studentName?: string
  studentNo?: string
  invoiceId: string | null
  invoiceNo?: string | null
  amountMinor: number
  currency?: string
  method: PaymentMethod | 'card'
  status: 'pending' | 'success' | 'failed' | 'reversed'
  isProvisional?: boolean
  paidAt: string
  notes: string | null
  /** Set for payments made online through Paystack. */
  paystackReference?: string | null
}

/** Where the school's online fee payments are paid out (a Paystack subaccount). */
export interface PayoutAccount {
  kind: 'bank' | 'mobile_money'
  bankCode: string
  bankName: string
  /** Only the last 4 digits are shown. */
  accountNumber: string
  accountName: string
  isActive: boolean
}

export interface PayoutInfo {
  /** False when the server has no Paystack key: online payment is unavailable. */
  paymentsEnabled: boolean
  pricing: { commissionPercent: number; paystackPercent: number }
  account: PayoutAccount | null
}

export interface PayoutBank { name: string; code: string; type: string | null }

/** What a parent pays online: the amount toward the invoice plus Paystack's fee. */
export interface OnlinePrice { amountMinor: number; feeMinor: number; commissionMinor: number; chargedMinor: number }

export interface OnlineCheckout { reference: string; authorizationUrl: string; amountMinor: number; feeMinor: number; chargedMinor: number }

export interface FeeReconciliation {
  day: string
  checked: number
  matched: number
  fixed: number
  problems: { kind: 'not_recorded' | 'amount_mismatch' | 'not_on_paystack'; reference: string; detail: string }[]
  ranAt?: string
}

export interface InvoiceDetail extends Invoice {
  lines: { id: string; feeItemId: string | null; description: string; amountMinor: number }[]
  payments: Payment[]
}

export interface FeeSummary {
  termId: string
  totalMinor: number
  collectedMinor: number
  outstandingMinor: number
  invoiceCount: number
}

export interface ReportCard {
  school: {
    name: string; motto: string | null; address: string | null; phone: string | null; email: string | null
    logoUrl: string | null; reportNextTermName: string | null; reportNextTermFeeMinor: number
  }
  term: { id: string; name: string; sequence: number; startsOn: string | null; endsOn: string | null; academicYear: string }
  student: {
    id: string; studentNo: string; name: string; gender: string; dateOfBirth: string; photoUrl: string | null
    status: StudentStatus; classId: string; className: string
  }
  results: { subjectId: string; subject: string; subjectCode: string; ca: number; exam: number; total: number; grade: string; remark: string | null }[]
  average: number | null
  position: number | null
  classSize: number
  billing: { totalMinor: number; paidMinor: number; balanceMinor: number }
  attendance: AttendanceCounts
}

/** A report built in the background: report cards or fee statements for a class or the whole school. */
export interface ReportJob {
  id: string
  kind: 'report_cards' | 'fee_statements' | 'publish_report_cards'
  status: 'queued' | 'running' | 'done' | 'failed' | 'expired'
  termId: string
  termName?: string
  classId: string | null
  /** null: the whole school */
  className?: string | null
  progress: number
  total: number
  fileName: string | null
  fileSize: number | null
  error: string | null
  createdAt: string
  finishedAt: string | null
}

/** A notice from the school to parents (shown in the parents' app; emergencies also texted). */
export interface Notice {
  id: string
  kind: 'general' | 'pta' | 'event' | 'emergency'
  title: string
  body: string
  classId: string | null
  className?: string | null
  sentByName?: string | null
  pushSent: number
  smsSent: number
  smsFailed: number
  createdAt: string
}

/** Whether a term's results are published to parents, and the report cards made for it. */
export interface ResultsPublication {
  termId: string
  publishedAt: string | null
  reportCards: number
  job: Pick<ReportJob, 'id' | 'status' | 'progress' | 'total' | 'error' | 'createdAt' | 'finishedAt'> | null
}

export interface Dashboard {
  termId: string
  totals: { students: number; parents: number; staff: number; classes: number }
  gender: { male: number; female: number }
  enrolmentByClass: { classId: string; className: string; students: number }[]
  fees: { collectedMinor: number; outstandingMinor: number }
  feesByClass: { classId: string; className: string; collectedMinor: number; outstandingMinor: number }[]
  topStudents: { studentId: string; studentName: string; className: string; average: number }[]
}

export interface AppNotification {
  id: string
  kind: 'absent' | 'fee_owed' | 'fee_paid_online' | 'payment_check' | 'credit' | 'poor_performance' | 'unassigned_staff' | 'empty_class' | 'no_parent'
  severity: 'info' | 'warning' | 'error'
  title: string
  body: string
  refId: string
  refName: string
}

// ── Inputs ───────────────────────────────────────────────────────────────────

export interface StudentInput {
  name: string
  gender: 'male' | 'female'
  dateOfBirth: string
  classId: string
  parentId?: string | null
  phone?: string | null
  address?: string | null
  photoUrl?: string | null
  admittedOn?: string
  studentNo?: string
}

export interface ParentInput { name: string; phone: string; email?: string | null; address?: string | null; photoUrl?: string | null }
export interface StaffInput { name: string; jobTitle: string; phone?: string | null; email?: string | null; subject?: string | null; classId?: string | null; staffNo?: string }
export interface SchoolInput {
  name: string; motto?: string | null; address?: string | null; phone?: string | null; email?: string | null
  reportNextTermName?: string | null; reportNextTermFeeMinor: number
}

// ── Working offline ──────────────────────────────────────────────────────────
// Reads: the server's answer, or this computer's saved copy when offline (see
// http.ts), with changes still waiting to be sent shown on top. Writes that
// work offline (decision D6) go through save() in offline/outbox.ts, online
// or not: kept on this computer first, then sent. They return what the screen
// should show, which is this computer's version while the change is waiting.

const isOffline = (e: unknown) => e instanceof ApiError && e.status === 0

/** The whole school's saved lists, used to answer questions offline. */
async function savedLists() {
  const [students, classes, parents] = await Promise.all([
    cachedGet<Student[]>('/students?status=all'),
    cachedGet<Class[]>('/classes'),
    cachedGet<Parent[]>('/parents'),
  ])
  return { students: students ?? [], classes: classes ?? [], parents: parents ?? [] }
}

// What this computer last showed (waiting changes included), so edits can say
// what they changed from: the server uses it to spot conflicting edits.
const seenResults = new Map<string, { ca: number; exam: number }>()
const seenStudents = new Map<string, Student>()
const seenParents = new Map<string, Parent>()
const resultKey = (studentId: string, subjectId: string, termId: string) => `${studentId}|${subjectId}|${termId}`

function remember<T extends { id: string }>(map: Map<string, T>, rows: T[]): T[] {
  for (const r of rows) map.set(r.id, r)
  return rows
}

function beforeValues(previous: object | undefined, changes: object): Record<string, unknown> | undefined {
  if (!previous) return undefined
  return Object.fromEntries(Object.keys(changes).map((k) => [k, (previous as Record<string, unknown>)[k] ?? null]))
}

async function getStudents(params: { classId?: string; parentId?: string; status?: StudentStatus | 'all'; q?: string } = {}) {
  const lists = await savedLists()
  let rows: Student[]
  try {
    rows = await get<Student[]>(`/students${query(params)}`)
  } catch (e) {
    if (!isOffline(e) || lists.students.length === 0) throw e
    rows = filterStudents(lists.students, params)
  }
  return remember(seenStudents, overlayStudents(rows, lists, params))
}

async function getStudent(id: string) {
  const lists = await savedLists()
  let row: Student | undefined
  try {
    row = await get<Student>(`/students/${id}`)
  } catch (e) {
    if (!isOffline(e)) throw e
    row = lists.students.find((s) => s.id === id)
  }
  const [shown] = overlayStudents(row ? [row] : [], lists).filter((s) => s.id === id)
  if (!shown) throw new ApiError(0, 'offline', 'This student has not been loaded on this computer yet.')
  seenStudents.set(id, shown)
  return shown
}

async function getParents(q?: string) {
  let rows: Parent[]
  try {
    rows = await get<Parent[]>(`/parents${query({ q })}`)
  } catch (e) {
    const all = isOffline(e) ? await cachedGet<Parent[]>('/parents') : undefined
    if (!all) throw e
    const needle = q?.trim().toLowerCase()
    rows = needle ? all.filter((p) => p.name.toLowerCase().includes(needle) || p.phone.includes(needle)) : all
  }
  return remember(seenParents, overlayParents(rows))
}

async function getAttendance(classId: string, date: string) {
  let rows: AttendanceRow[]
  try {
    rows = await get<AttendanceRow[]>(`/attendance${query({ classId, date })}`)
  } catch (e) {
    if (!isOffline(e)) throw e
    // Not opened for this day yet: build the register from the saved class list.
    const lists = await savedLists()
    const students = overlayStudents(lists.students, lists, { classId, status: 'active' })
    if (students.length === 0) throw e
    rows = students.map((s) => ({ studentId: s.id, studentName: s.name, studentNo: s.studentNo, id: null, status: null }))
  }
  return overlayAttendance(rows, classId, date)
}

async function getResults(params: { classId?: string; subjectId?: string; studentId?: string; termId?: string; allTerms?: boolean }) {
  const rows = await get<Result[]>(`/results${query(params)}`)
  const { students } = await savedLists()
  const shown = overlayResults(rows, students, params)
  // A mark sheet: whoever is not on it has no result any more.
  if (params.subjectId && params.termId) {
    for (const key of seenResults.keys()) if (key.endsWith(resultKey('', params.subjectId, params.termId))) seenResults.delete(key)
  }
  for (const r of shown) seenResults.set(resultKey(r.studentId, r.subjectId, r.termId), { ca: r.ca, exam: r.exam })
  return shown
}

/** A bill whose answer was lost: it may have been saved, so the next try for that pupil and term says it is the same one. */
const unansweredBills = new Map<string, { id: string; opId: string; content: string }>()

/**
 * Bills one student. Needs a connection, and never waits on this computer; but
 * like the saves that do, sending it again after a lost answer can't bill twice.
 */
async function createInvoice(input: { studentId: string; termId?: string; dueOn?: string | null; notes?: string | null; lines: { description: string; amountMinor: number; feeItemId?: string | null }[] }) {
  // The pupil may still be waiting to be sent.
  if (syncState().pending.length > 0) await pushChanges()
  const key = `${input.studentId}|${input.termId ?? ''}`
  const content = JSON.stringify(input)
  const earlier = unansweredBills.get(key)
  const bill = earlier?.content === content ? earlier : { id: earlier?.id ?? crypto.randomUUID(), opId: crypto.randomUUID(), content }
  unansweredBills.set(key, bill)
  try {
    const saved = await sendNow({ opId: bill.opId, type: 'invoice.create', payload: { ...input, id: bill.id }, madeAt: now().toISOString() })
    unansweredBills.delete(key)
    return saved as Invoice
  } catch (e) {
    if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) throw e // still not known
    unansweredBills.delete(key)
    if ((e.details as { constraint?: string } | undefined)?.constraint === 'student_invoices_pkey') {
      throw new ApiError(e.status, e.code, 'An earlier bill for this pupil was saved after all, although the answer never arrived. Look at the pupil’s bills. If this one is still needed, save it again.')
    }
    throw e
  }
}

const label = (what: string, detail?: string) => (detail ? `${what} · ${detail}` : what)

// ── Endpoints ────────────────────────────────────────────────────────────────

export const api = {
  // School and calendar
  getSchool: () => get<School>('/school'),
  updateSchool: (input: SchoolInput) => put<School>('/school', input),
  getAcademicYears: () => get<AcademicYear[]>('/academic-years'),
  createAcademicYear: (input: { name: string; startsOn?: string | null; endsOn?: string | null; termCount?: number }) =>
    post<AcademicYear>('/academic-years', input),
  updateTerm: (id: string, input: { name?: string; startsOn?: string | null; endsOn?: string | null; isCurrent?: true }) =>
    patch<Term>(`/terms/${id}`, input),

  // Classes and subjects
  getClasses: () => get<Class[]>('/classes'),
  createClass: (input: { name: string; level: string; section?: string | null }) => post<Class>('/classes', input),
  updateClass: (id: string, input: { name?: string; level?: string; section?: string | null }) => patch<Class>(`/classes/${id}`, input),
  deleteClass: (id: string) => del(`/classes/${id}`),
  setClassSubjects: (id: string, subjectIds: string[]) => put<Subject[]>(`/classes/${id}/subjects`, { subjectIds }),
  getSubjects: () => get<Subject[]>('/subjects'),
  createSubject: (input: { name: string; code: string }) => post<Subject>('/subjects', input),
  updateSubject: (id: string, input: { name?: string; code?: string }) => patch<Subject>(`/subjects/${id}`, input),
  deleteSubject: (id: string) => del(`/subjects/${id}`),

  // People
  getParents,
  getParent: (id: string) => get<ParentDetail>(`/parents/${id}`),
  createParent: async (input: ParentInput): Promise<Parent> => {
    const id = crypto.randomUUID()
    const saved = await save('parent.create', { id, ...input }, label('New parent', input.name))
    if (saved.status !== 'waiting') return saved.result as Parent
    return { id, name: input.name, phone: input.phone, email: input.email ?? null, address: input.address ?? null, photoUrl: input.photoUrl ?? null, studentCount: 0 }
  },
  updateParent: async (id: string, input: Partial<ParentInput>): Promise<Parent> => {
    const previous = seenParents.get(id)
    const saved = await save('parent.update', { id, changes: input, before: beforeValues(previous, input) }, label('Edit parent', input.name ?? previous?.name))
    const shown = { ...previous, ...(saved.status === 'waiting' ? input : saved.result as Parent), id } as Parent
    seenParents.set(id, shown)
    return shown
  },
  deleteParent: (id: string) => del(`/parents/${id}`),

  getStaff: () => get<Staff[]>('/staff'),
  createStaff: (input: StaffInput) => post<Staff>('/staff', input),
  updateStaff: (id: string, input: Partial<StaffInput>) => patch<Staff>(`/staff/${id}`, input),
  deleteStaff: (id: string) => del(`/staff/${id}`),

  getStudents,
  getStudent,
  createStudent: async (input: StudentInput): Promise<Student> => {
    const id = crypto.randomUUID()
    const saved = await save('student.create', { id, ...input }, label('New student', input.name))
    if (saved.status !== 'waiting') return saved.result as Student
    const [shown] = overlayStudents([], await savedLists()).filter((s) => s.id === id)
    return shown ?? ({ id, studentNo: PENDING_NUMBER, ...input } as unknown as Student)
  },
  updateStudent: async (id: string, input: Partial<StudentInput> & { status?: StudentStatus }): Promise<Student> => {
    const previous = seenStudents.get(id)
    const saved = await save('student.update', { id, changes: input, before: beforeValues(previous, input) }, label('Edit student', input.name ?? previous?.name))
    const shown = saved.status !== 'waiting' ? saved.result as Student
      : overlayStudents([{ ...previous, ...input, id } as Student], await savedLists()).find((s) => s.id === id)!
    seenStudents.set(id, shown)
    return shown
  },
  deleteStudent: (id: string) => del(`/students/${id}`),

  // Login accounts and computers
  getUsers: () => get<AppUser[]>('/users'),
  createUser: (input: { name: string; role: StaffRole; password: string; email?: string | null; staffId?: string | null }) =>
    post<AppUser>('/users', input),
  updateUser: (id: string, input: { name?: string; email?: string | null; role?: StaffRole; status?: 'active' | 'disabled' }) =>
    patch<AppUser>(`/users/${id}`, input),
  deleteUser: (id: string) => del(`/users/${id}`),
  resetUserPassword: (id: string, newPassword: string) => put<void>(`/users/${id}/password`, { newPassword }),
  changeMyPassword: (currentPassword: string, newPassword: string) => put<void>('/me/password', { currentPassword, newPassword }),
  getDevices: () => get<Device[]>('/devices'),
  revokeDevice: (id: string) => post<void>(`/devices/${id}/revoke`),

  // Assessment
  getCAEntries: async (params: { classId?: string; subjectId?: string; studentId?: string; termId?: string }) => {
    const rows = await get<CAEntry[]>(`/ca-entries${query(params)}`)
    return overlayCAEntries(rows, (await savedLists()).students, params)
  },
  addCAEntries: (input: { subjectId: string; termId?: string; assessmentType: string; maxScore: number; entries: { studentId: string; score: number }[] }): Promise<void> =>
    save('ca.add', { ...input, entries: input.entries.map((e) => ({ id: crypto.randomUUID(), ...e })) },
      label('CA scores', `${input.assessmentType}, ${input.entries.length} student(s)`)).then(() => undefined),
  updateCAEntry: (id: string, input: { score: number; maxScore?: number }) => patch<CAEntry>(`/ca-entries/${id}`, input),
  deleteCAEntry: (id: string) => del(`/ca-entries/${id}`),
  getCAScores: (params: { classId?: string; subjectId?: string; studentId?: string; termId?: string }) =>
    get<CAScore[]>(`/ca-scores${query(params)}`),
  getResults,
  saveResults: async (input: { subjectId: string; termId: string; entries: { studentId: string; ca: number; exam: number }[] }): Promise<void> => {
    const key = (studentId: string) => resultKey(studentId, input.subjectId, input.termId)
    // Each score says what it was when last shown here, so the server can spot
    // a teacher on another computer having changed it meanwhile. Scores the
    // person left as they were are not theirs to save.
    const entries = input.entries
      .map((e) => ({ ...e, base: seenResults.get(key(e.studentId)) ?? null }))
      .filter((e) => e.base?.ca !== e.ca || e.base.exam !== e.exam)
    if (entries.length === 0) return
    // A label worked out from the payload: a corrected mark sheet folds into the one waiting.
    await save('result.save', { ...input, entries }, (p) => label('Exam scores', `${(p.entries as unknown[]).length} student(s)`))
    // The next correction starts from here, even for a score someone else changed: that one is decided in Needs review.
    for (const { studentId, ca, exam } of entries) seenResults.set(key(studentId), { ca, exam })
  },
  deleteResult: (id: string) => del(`/results/${id}`),

  // Attendance
  getAttendance,
  saveAttendance: (input: { classId: string; date: string; termId?: string; records: { studentId: string; status: AttendanceStatus }[] }): Promise<void> =>
    save('attendance.save', input, label('Attendance', input.date)).then(() => undefined),
  getAttendanceSummary: (studentId: string, termId?: string) =>
    get<AttendanceCounts>(`/attendance/summary${query({ studentId, termId })}`),
  getClassAttendanceSummary: (classId: string, termId?: string) =>
    get<ClassAttendanceRow[]>(`/attendance/class-summary${query({ classId, termId })}`),

  // Fees
  getFeeItems: (termId?: string) => get<FeeItem[]>(`/fee-items${query({ termId })}`),
  createFeeItem: (input: { name: string; amountMinor: number; termId?: string; classId?: string | null }) =>
    post<FeeItem>('/fee-items', input),
  updateFeeItem: (id: string, input: { name?: string; amountMinor?: number; classId?: string | null; isActive?: boolean }) =>
    patch<FeeItem>(`/fee-items/${id}`, input),
  deleteFeeItem: (id: string) => del(`/fee-items/${id}`),
  getInvoices: async (params: { termId?: string; classId?: string; studentId?: string; status?: 'paid' | 'part_paid' | 'unpaid' | 'all'; allTerms?: boolean } = {}) =>
    overlayInvoices(await get<Invoice[]>(`/invoices${query(params)}`)),
  getInvoice: async (id: string) => overlayInvoiceDetail(await get<InvoiceDetail>(`/invoices/${id}`)),
  createInvoice,
  generateInvoices: (input: { termId?: string; classId?: string; dueOn?: string | null }) =>
    post<{ created: number }>('/invoices/generate', input),
  voidInvoice: (id: string, reason: string) => post<Invoice>(`/invoices/${id}/void`, { reason }),
  getPayments: (params: { studentId?: string; invoiceId?: string; termId?: string } = {}) =>
    get<Payment[]>(`/payments${query(params)}`),
  recordPayment: async (input: { studentId: string; invoiceId?: string | null; amountMinor: number; method: PaymentMethod; paidAt?: string; notes?: string | null }): Promise<Payment> => {
    const id = crypto.randomUUID()
    const paidAt = input.paidAt ?? now().toISOString()
    const saved = await save('payment.record', { id, ...input, paidAt }, label('Payment', `GH₵ ${(input.amountMinor / 100).toFixed(2)}`))
    if (saved.status !== 'waiting') return saved.result as Payment
    // The receipt is provisional; the real number comes with the server's answer.
    return { id, receiptNo: PENDING_NUMBER, studentId: input.studentId, invoiceId: input.invoiceId ?? null, amountMinor: input.amountMinor, method: input.method, status: 'pending', isProvisional: true, paidAt, notes: input.notes ?? null }
  },
  reversePayment: (id: string, reason: string) => post<Payment>(`/payments/${id}/reverse`, { reason }),
  getFeeSummary: (params: { termId?: string; classId?: string } = {}) => get<FeeSummary>(`/fees/summary${query(params)}`),

  // Online fee payments through Paystack (need a connection: never queued offline)
  getPayouts: () => get<PayoutInfo>('/payouts'),
  getPayoutBanks: (kind: 'bank' | 'mobile_money') => get<PayoutBank[]>(`/payouts/banks${query({ kind })}`),
  savePayout: (input: { kind: 'bank' | 'mobile_money'; bankCode: string; accountNumber: string; accountName: string }) =>
    put<PayoutAccount>('/payouts', input),
  getOnlinePrice: (amountMinor: number) => get<OnlinePrice>(`/fees/online-price${query({ amountMinor: String(amountMinor) })}`),
  startOnlinePayment: (input: { invoiceId: string; amountMinor?: number; email?: string }) => post<OnlineCheckout>('/fees/checkout', input),
  /** What Paystack says about a payment now; @sms/shared/checkout reads it. */
  checkOnlinePayment: (reference: string) => post<CheckoutAnswer>(`/fees/checkouts/${encodeURIComponent(reference)}/check`),
  refundPayment: (id: string, reason: string) =>
    post<{ paymentId: string; receiptNo: string | null; refundStatus: 'pending' | 'processed' | 'failed' }>(`/payments/${id}/refund`, { reason }),
  getReconciliations: () => get<FeeReconciliation[]>('/fees/reconciliation'),
  runReconciliation: (day?: string) => post<FeeReconciliation>('/fees/reconciliation', day ? { day } : {}),

  // Year-end, reports, dashboard
  promoteClass: (input: { classId: string; nextClassId: string | null; repeatStudentIds: string[] }) =>
    post<{ promoted: number; graduated: number; repeated: number }>('/promotions', input),
  getReportCard: (studentId: string, termId?: string) => get<ReportCard>(`/students/${studentId}/report-card${query({ termId })}`),

  // Reports built in the background (online only)
  requestReport: (input: { kind: 'report_cards' | 'fee_statements'; termId?: string; classId?: string | null }) =>
    post<ReportJob>('/reports/jobs', input),
  getReportJobs: () => get<ReportJob[]>('/reports/jobs'),
  /** Downloads a finished report and saves it like any other PDF. */
  downloadReport: async (job: Pick<ReportJob, 'id' | 'fileName'>) => {
    const { blob, fileName } = await downloadFile(`/reports/jobs/${job.id}/file`)
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = fileName ?? job.fileName ?? 'report.pdf'
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  },
  // Notices to parents (online only)
  getNotices: () => get<Notice[]>('/notices'),
  sendNotice: (input: { kind: Notice['kind']; title: string; body: string; classId?: string | null }) =>
    post<Notice & { parentsReached: number; smsAvailable: boolean }>('/notices', input),

  getResultsPublication: (termId: string) => get<ResultsPublication>(`/terms/${termId}/publication`),
  publishResults: (termId: string) => post<ReportJob>(`/terms/${termId}/publish-results`),
  unpublishResults: (termId: string) => post<{ termId: string; publishedAt: null }>(`/terms/${termId}/unpublish-results`),
  getDashboard: (termId?: string) => get<Dashboard>(`/dashboard${query({ termId })}`),
  getNotifications: () => get<AppNotification[]>('/notifications'),
}

/**
 * Keeps this computer's copy of the school's main lists fresh, so screens
 * work offline even for combinations not opened yet. Called after sign-in and
 * every few minutes while online.
 */
export async function refreshOfflineCopy(): Promise<void> {
  const features = currentSession()?.user.features ?? []
  const paths = ['/school', '/academic-years', '/classes', '/subjects']
  if (features.includes('students')) paths.push('/students?status=all')
  if (features.includes('parents')) paths.push('/parents')
  if (features.includes('staff')) paths.push('/staff')
  await Promise.allSettled(paths.map((p) => get(p)))
}
