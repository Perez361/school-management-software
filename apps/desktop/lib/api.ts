/**
 * lib/api.ts: every call the desktop app makes to the platform API.
 * What each call answers is described in @sms/shared/answers, and what the
 * routes do in docs/api.md. IDs are UUID strings, money is in
 * pesewas (fields ending `Minor`), dates are 'YYYY-MM-DD'. Leaving out
 * `termId` means the school's current term.
 */
import type {
  AcademicYear, AppNotification, AppUser, AskedReport, AttendanceRow, AttendanceStatus, CAEntry, CheckoutAnswer, Class, ClassAttendanceRow, Dashboard, Device,
  DuplicatePayment, FeeItem, FeeReconciliation, Invoice, InvoiceDetailAnswer, Notice, OnlineCheckout, OnlinePrice, ParentRow, PaymentMethod, PaymentRow, PayoutAccount,
  PayoutBank, PayoutInfo, Promotion, QueuedReport, ReportCard, ReportJob, Result, ResultsPublication, SavedClass, SavedParent, SavedPayment, SavedSchool, SavedStaff,
  School, SentNotice, Staff, StaffRole, Student, StudentStatus, Subject, Term, WithoutPhoto,
} from '@sms/shared/answers'
import { caFromScores } from '@sms/shared/gradebook'
import { checkHere } from './duplicates'
import { ApiError, cachedGet, currentSession, downloadFile, query, request } from './http'
import { now } from './offline/clock'
import { editOf, type Conflict, type Score, type ScoreConflict } from './offline/conflicts'
import { connectionStatus } from './offline/connection'
import { pushChanges, save, sendNow, syncState } from './offline/outbox'
import {
  filterStudents, markKey, notMarked, overlayAttendance, overlayCAEntries, overlayInvoiceDetail, overlayInvoices,
  overlayParents, overlayResults, overlayStudents, PENDING_NUMBER, sheetsWaiting,
} from './offline/overlay'

export { ApiError } from './http'

const get = <T>(path: string) => request<T>('GET', path)
const post = <T>(path: string, body: unknown = {}) => request<T>('POST', path, body)
const put = <T>(path: string, body: unknown) => request<T>('PUT', path, body)
const patch = <T>(path: string, body: unknown) => request<T>('PATCH', path, body)
const del = (path: string) => request<void>('DELETE', path)

// ── What the server answers ──────────────────────────────────────────────────
// Described once, for the server and both apps, in packages/shared/src/answers.ts.
// Here: only what a screen may hold that the server never sends in that form.

export type {
  AcademicYear, AppNotification, AppUser, AttendanceCounts, AttendanceRow, AttendanceStatus, BillCredit, CAEntry, Class, ClassAttendanceRow, Dashboard, Device,
  DuplicatePayment, FeeItem, FeeReconciliation, Invoice, Notice, OnlineCheckout, OnlinePrice, PaymentMethod, PayoutAccount, PayoutBank, PayoutInfo, RecordedPayment,
  ReportCard, ReportJob, Result, ResultsPublication, School, Staff, StaffRole, Student, StudentStatus, Subject, Term, TermSummary,
} from '@sms/shared/answers'

/** A pupil's CA in one subject and term, worked out here from their scores. */
export interface CAScore {
  studentId: string
  subjectId: string
  termId: string
  /** Out of 50. */
  caTotal: number
}

/** A parent from the list, or as just saved (then without the count). */
export type Parent = SavedParent & Partial<Pick<ParentRow, 'studentCount'>>

/**
 * A payment from the list, from its bill, or one still waiting here: only the
 * first is complete, and a bill's payments don't repeat whose they are.
 */
export type Payment = Pick<PaymentRow, 'id' | 'receiptNo' | 'invoiceId' | 'amountMinor' | 'method' | 'status' | 'paidAt' | 'notes'> & Partial<PaymentRow>

export interface InvoiceDetail extends Omit<InvoiceDetailAnswer, 'payments'> {
  /** Offline, and never opened on this computer: the lines and the earlier payments are not known here. */
  totalsOnly?: boolean
  payments: Payment[]
}

// ── Inputs ───────────────────────────────────────────────────────────────────

/** Money the school gave back itself. The `id` is made here, so asking again after a lost answer can't record it twice. */
export interface GiveBackInput { id: string; amountMinor: number; method: PaymentMethod; givenOn: string; reason: string }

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

/** Throws (status 0) when the server can't be reached, even if an older answer is kept here. */
const getNow = <T>(path: string) => request<T>('GET', path, undefined, { keptCopy: false })

/**
 * The whole school's saved lists, used to answer questions offline. They are
 * renewed after every change, unlike the kept answer to one question: a class
 * list opened last week may still have a pupil who has left since.
 */
async function savedLists() {
  const [students, classes, parents] = await Promise.all([
    cachedGet<Student[]>('/students?status=all'),
    cachedGet<Class[]>('/classes'),
    cachedGet<Parent[]>('/parents'),
  ])
  return { students: students ?? [], classes: classes ?? [], parents: parents ?? [] }
}

/** A person as they are after an edit that is still waiting, except where someone else's version stays. */
const edited = <T extends object>(shown: T, changes: object, theirs: Conflict[]): T => ({
  ...shown, ...changes, ...Object.fromEntries(theirs.flatMap((c) => ('field' in c ? [[c.field, c.server]] : []))),
})

/** Pupils at the school, unless `status` asks for those who left (however they did) or everyone. */
async function getStudents(params: { classId?: string; parentId?: string; status?: StudentStatus | 'left' | 'all'; q?: string } = {}) {
  const lists = await savedLists()
  let rows: Student[]
  try {
    rows = await getNow<Student[]>(`/students${query(params)}`)
  } catch (e) {
    if (!isOffline(e)) throw e
    rows = lists.students.length > 0 ? filterStudents(lists.students, params) : await get<Student[]>(`/students${query(params)}`)
  }
  return overlayStudents(rows, lists, params)
}

async function getStudent(id: string) {
  const lists = await savedLists()
  let row: Student | undefined
  try {
    row = await getNow<Student>(`/students/${id}`)
  } catch (e) {
    if (!isOffline(e)) throw e
    row = lists.students.find((s) => s.id === id) ?? await cachedGet<Student>(`/students/${id}`)
  }
  const [shown] = overlayStudents(row ? [row] : [], lists).filter((s) => s.id === id)
  if (!shown) throw new ApiError(0, 'offline', 'This student has not been loaded on this computer yet.')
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
  return overlayParents(rows)
}

async function getAttendance(classId: string, date: string) {
  const lists = await savedLists()
  const inClass = overlayStudents(lists.students, lists, { classId, status: 'active' })
  const path = `/attendance${query({ classId, date })}`
  let rows: AttendanceRow[]
  try {
    rows = await getNow<AttendanceRow[]>(path)
  } catch (e) {
    if (!isOffline(e)) throw e
    // Who is in the class now, with the marks of this register if it was opened here.
    const kept = new Map((await cachedGet<AttendanceRow[]>(path))?.map((r) => [r.studentId, r]))
    if (inClass.length === 0) throw e
    rows = inClass.map((s) => kept.get(s.id) ?? notMarked(s))
  }
  return overlayAttendance(rows, inClass, classId, date)
}

type MarkQuery = { classId?: string; subjectId?: string; studentId?: string; termId?: string }

async function getCAEntries(params: MarkQuery) {
  const rows = await get<CAEntry[]>(`/ca-entries${query(params)}`)
  return overlayCAEntries(rows, (await savedLists()).students, params)
}

/** Worked out from the scores with the server's own rule, so scores still waiting count too. */
async function getCAScores(params: MarkQuery): Promise<CAScore[]> {
  const scores = new Map<string, CAEntry[]>()
  for (const e of await getCAEntries(params)) scores.set(markKey(e), [...(scores.get(markKey(e)) ?? []), e])
  return [...scores.values()].map((own) =>
    ({ studentId: own[0].studentId, subjectId: own[0].subjectId, termId: own[0].termId, caTotal: caFromScores(own) ?? 0 }))
}

async function getResults(params: MarkQuery & { allTerms?: boolean }) {
  const rows = await get<Result[]>(`/results${query(params)}`)
  const { students } = await savedLists()
  const ca = new Map<string, number>()
  await Promise.all(sheetsWaiting(students, params).map(async (sheet) => {
    for (const s of await getCAScores(sheet).catch(() => [])) ca.set(markKey(s), s.caTotal)
  }))
  return overlayResults(rows, students, params, ca)
}

type InvoiceQuery = { termId?: string; classId?: string; studentId?: string; status?: 'paid' | 'part_paid' | 'unpaid' | 'all'; allTerms?: boolean }

/** This computer's copy of all the bills of a term: the current one is kept fresh for when it is offline. */
const termBills = (termId: string) => cachedGet<Invoice[]>(`/invoices${query({ termId })}`)

function filterInvoices(rows: Invoice[], { classId, studentId, status = 'all' }: InvoiceQuery): Invoice[] {
  const has = (i: Invoice) => (i.balanceMinor <= 0 ? 'paid' : i.paidMinor > 0 ? 'part_paid' : 'unpaid')
  return rows.filter((i) =>
    (!classId || i.classId === classId) && (!studentId || i.studentId === studentId) && (status === 'all' || has(i) === status))
}

async function getInvoices(params: InvoiceQuery = {}): Promise<Invoice[]> {
  let rows: Invoice[] | undefined
  let problem: unknown
  try {
    rows = await get<Invoice[]>(`/invoices${query(params)}`)
  } catch (e) {
    if (!isOffline(e)) throw e
    problem = e
  }
  if (connectionStatus() === 'offline' && params.termId && !params.allTerms) {
    // The whole term's copy is refreshed all the time; the one of a single pupil or class may be from last week.
    const all = await termBills(params.termId)
    if (all) return filterInvoices(overlayInvoices(all), params)
  }
  if (!rows) throw problem
  return overlayInvoices(rows)
}

/** While offline, a bill that was never opened on this computer: its totals and waiting payments. */
async function getInvoiceTotals(id: string): Promise<InvoiceDetail | null> {
  if (connectionStatus() !== 'offline') return null
  const termId = (await cachedGet<School>('/school'))?.currentTerm?.id
  const bill = termId ? (await termBills(termId))?.find((i) => i.id === id) : undefined
  return bill ? overlayInvoiceDetail({ ...bill, lines: [], payments: [], totalsOnly: true }) : null
}

/** Fetches the term's bills again, once things have been quiet for a moment. */
let billsTimer: ReturnType<typeof setTimeout> | undefined
function billsChanged() {
  clearTimeout(billsTimer)
  billsTimer = setTimeout(() => { refreshTermBills().catch(() => {}) }, 5_000)
}
async function refreshTermBills() {
  const termId = (await cachedGet<School>('/school'))?.currentTerm?.id
  if (termId && connectionStatus() === 'online') await get(`/invoices${query({ termId })}`)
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
    billsChanged()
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
  updateSchool: (input: SchoolInput) => put<SavedSchool>('/school', input),
  getAcademicYears: () => get<AcademicYear[]>('/academic-years'),
  createAcademicYear: (input: { name: string; startsOn?: string | null; endsOn?: string | null; termCount?: number }) =>
    post<AcademicYear>('/academic-years', input),
  updateTerm: (id: string, input: { name?: string; startsOn?: string | null; endsOn?: string | null; isCurrent?: true }) =>
    patch<Term>(`/terms/${id}`, input),

  // Classes and subjects
  getClasses: () => get<Class[]>('/classes'),
  createClass: (input: { name: string; level: string; section?: string | null }) => post<SavedClass>('/classes', input),
  deleteClass: (id: string) => del(`/classes/${id}`),
  getSubjects: () => get<Subject[]>('/subjects'),
  createSubject: (input: { name: string; code: string }) => post<Subject>('/subjects', input),
  updateSubject: (id: string, input: { name?: string; code?: string }) => patch<Subject>(`/subjects/${id}`, input),
  deleteSubject: (id: string) => del(`/subjects/${id}`),

  // People
  getParents,
  createParent: async (input: ParentInput): Promise<Parent> => {
    const id = crypto.randomUUID()
    const saved = await save('parent.create', { id, ...input }, label('New parent', input.name))
    if (saved.status !== 'waiting') return { photoUrl: input.photoUrl ?? null, ...(saved.result as WithoutPhoto<SavedParent>) }
    return { id, name: input.name, phone: input.phone, email: input.email ?? null, address: input.address ?? null, photoUrl: input.photoUrl ?? null, studentCount: 0 }
  },
  /** `shown` is the parent as the form showed them when it opened: only what differs from it is saved. */
  updateParent: async (shown: Parent, input: Partial<ParentInput>): Promise<Parent> => {
    const edit = editOf(shown, input)
    if (!edit) return shown
    const saved = await save('parent.update', { id: shown.id, ...edit }, label('Edit parent', input.name ?? shown.name))
    return saved.status === 'saved' ? { ...edited(shown, edit.changes, saved.theirs), ...(saved.result as WithoutPhoto<SavedParent>) } : edited(shown, edit.changes, saved.theirs)
  },
  deleteParent: (id: string) => del(`/parents/${id}`),

  getStaff: () => get<Staff[]>('/staff'),
  /** The form chooses the `id`, so sending it again after a lost answer can't add them twice (useSendOnce). */
  createStaff: (input: StaffInput & { id: string }) => post<SavedStaff>('/staff', input),
  /** `shown` is the staff member as the form showed them when it opened: only what differs from it is saved. */
  updateStaff: async (shown: Staff, input: Partial<StaffInput>): Promise<Staff> => {
    const edit = editOf(shown, input)
    return edit ? { ...shown, ...await patch<SavedStaff>(`/staff/${shown.id}`, edit.changes) } : shown
  },
  deleteStaff: (id: string) => del(`/staff/${id}`),

  getStudents,
  getStudent,
  createStudent: async (input: StudentInput): Promise<Student> => {
    const id = crypto.randomUUID()
    const saved = await save('student.create', { id, ...input }, label('New student', input.name))
    if (saved.status !== 'waiting') return { photoUrl: input.photoUrl ?? null, ...(saved.result as WithoutPhoto<Student>) }
    const [shown] = overlayStudents([], await savedLists()).filter((s) => s.id === id)
    return shown ?? ({ id, studentNo: PENDING_NUMBER, ...input } as unknown as Student)
  },
  /** `shown` is the pupil as the screen showed them when it opened: only what differs from it is saved. */
  updateStudent: async (shown: Student, input: Partial<StudentInput> & { status?: StudentStatus; leftOn?: string | null; leavingNote?: string | null }): Promise<Student> => {
    const edit = editOf(shown, input)
    if (!edit) return shown
    const saved = await save('student.update', { id: shown.id, ...edit }, label(input.status === undefined ? 'Edit student' : input.status === 'active' ? 'Student came back' : 'Student left', input.name ?? shown.name))
    if (saved.status === 'saved') return { ...edited(shown, edit.changes, saved.theirs), ...(saved.result as WithoutPhoto<Student>) }
    const now = edited(shown, edit.changes, saved.theirs)
    return overlayStudents([now], await savedLists()).find((s) => s.id === shown.id) ?? now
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
  getDevices: () => get<Device[]>('/devices'),
  revokeDevice: (id: string) => post<void>(`/devices/${id}/revoke`),

  // Assessment
  getCAEntries,
  addCAEntries: (input: { subjectId: string; termId?: string; assessmentType: string; maxScore: number; entries: { studentId: string; score: number }[] }): Promise<void> =>
    save('ca.add', { ...input, entries: input.entries.map((e) => ({ id: crypto.randomUUID(), ...e })) },
      label('CA scores', `${input.assessmentType}, ${input.entries.length} student(s)`)).then(() => undefined),
  deleteCAEntry: (id: string) => del(`/ca-entries/${id}`),
  getCAScores,
  getResults,
  /**
   * Exam marks only: the CA comes from the CA scores. `base` is the mark the
   * sheet showed when it opened (null: none), so the server can spot that
   * someone else changed it meanwhile. Marks left as they were are not sent. Answers with those where the other version stays.
   */
  saveResults: async (input: { subjectId: string; termId: string; entries: (Score & { studentId: string; base: Score | null })[] }): Promise<ScoreConflict[]> => {
    const entries = input.entries.filter((e) => e.base?.exam !== e.exam)
    if (entries.length === 0) return []
    // A label worked out from the payload: a corrected mark sheet folds into the one waiting.
    const saved = await save('result.save', { ...input, entries }, (p) => label('Exam scores', `${(p.entries as unknown[]).length} student(s)`))
    return saved.theirs as ScoreConflict[]
  },

  // Attendance
  getAttendance,
  saveAttendance: (input: { classId: string; date: string; termId?: string; records: { studentId: string; status: AttendanceStatus }[] }): Promise<void> =>
    save('attendance.save', input, label('Attendance', input.date)).then(() => undefined),
  getClassAttendanceSummary: (classId: string, termId?: string) =>
    get<ClassAttendanceRow[]>(`/attendance/class-summary${query({ classId, termId })}`),

  // Fees
  getFeeItems: (termId?: string) => get<FeeItem[]>(`/fee-items${query({ termId })}`),
  createFeeItem: (input: { name: string; amountMinor: number; termId?: string; classId?: string | null }) =>
    post<Omit<FeeItem, 'className'>>('/fee-items', input),
  deleteFeeItem: (id: string) => del(`/fee-items/${id}`),
  getInvoices,
  getInvoice: async (id: string) => overlayInvoiceDetail(await get<InvoiceDetail>(`/invoices/${id}`)),
  getInvoiceTotals,
  createInvoice,
  generateInvoices: async (input: { termId?: string; classId?: string; dueOn?: string | null }) => {
    const done = await post<{ created: number }>('/invoices/generate', input)
    billsChanged()
    return done
  },
  voidInvoice: async (id: string, reason: string) => {
    const bill = await post<Invoice>(`/invoices/${id}/void`, { reason })
    billsChanged()
    return bill
  },
  /** Needs a connection. The `id` is made here, so asking again after a lost answer can't use the credit twice. */
  payWithCredit: async (invoiceId: string, input: { id: string; amountMinor: number }) => {
    const bill = await post<Invoice>(`/invoices/${invoiceId}/credit`, input)
    billsChanged()
    return bill
  },
  takeBackCredit: async (id: string, reason: string) => {
    const bill = await post<Invoice>(`/credit-uses/${id}/take-back`, { reason })
    billsChanged()
    return bill
  },
  getPayments: (params: { studentId?: string; invoiceId?: string; termId?: string } = {}) =>
    get<Payment[]>(`/payments${query(params)}`),
  /** `notDuplicateOf`: payments that looked like this one, which the person says are different money (see lib/duplicates.ts). */
  recordPayment: async (input: { studentId: string; invoiceId?: string | null; amountMinor: number; method: PaymentMethod; paidAt?: string; notes?: string | null; notDuplicateOf?: string[] }): Promise<Payment> => {
    const id = crypto.randomUUID()
    const paidAt = input.paidAt ?? now().toISOString()
    // Online the server checks; waiting here would let a later save go first.
    if (connectionStatus() === 'offline') await checkHere({ ...input, paidAt })
    const saved = await save('payment.record', { id, ...input, paidAt }, label('Payment', `GH₵ ${(input.amountMinor / 100).toFixed(2)}`))
    if (saved.status === 'saved') {
      billsChanged()
      return saved.result as SavedPayment
    }
    // The receipt is provisional; the real number comes with the server's answer.
    return { id, receiptNo: PENDING_NUMBER, studentId: input.studentId, invoiceId: input.invoiceId ?? null, amountMinor: input.amountMinor, method: input.method, status: 'pending', isProvisional: true, paidAt, notes: input.notes ?? null }
  },
  getDuplicatePayments: () => get<DuplicatePayment[]>('/payments/duplicates'),
  markNotDuplicate: (id: string) => post<void>(`/payments/${id}/not-duplicate`),
  reversePayment: async (id: string, reason: string) => {
    await post(`/payments/${id}/reverse`, { reason })
    billsChanged()
  },
  /** Records it only: the school gives the parent the money. Needs a connection. */
  giveBack: async (paymentId: string, input: GiveBackInput) => {
    await post<void>(`/payments/${paymentId}/give-back`, input)
    billsChanged()
  },
  undoGiveBack: async (id: string, reason: string) => {
    await post<void>(`/give-backs/${id}/undo`, { reason })
    billsChanged()
  },

  // Online fee payments through Paystack (need a connection: never queued offline)
  getPayouts: () => get<PayoutInfo>('/payouts'),
  getPayoutBanks: (kind: 'bank' | 'mobile_money') => get<PayoutBank[]>(`/payouts/banks${query({ kind })}`),
  savePayout: (input: { kind: 'bank' | 'mobile_money'; bankCode: string; accountNumber: string; accountName: string }) =>
    put<PayoutAccount>('/payouts', input),
  getOnlinePrice: (amountMinor: number) => get<OnlinePrice>(`/fees/online-price${query({ amountMinor: String(amountMinor) })}`),
  startOnlinePayment: (input: { invoiceId: string; amountMinor?: number; email?: string }) => post<OnlineCheckout>('/fees/checkout', input),
  /** What Paystack says about a payment now; @sms/shared/checkout reads it. */
  checkOnlinePayment: (reference: string) => post<CheckoutAnswer>(`/fees/checkouts/${encodeURIComponent(reference)}/check`),
  getReconciliations: () => get<FeeReconciliation[]>('/fees/reconciliation'),
  runReconciliation: (day?: string) => post<Omit<FeeReconciliation, 'ranAt'>>('/fees/reconciliation', day ? { day } : {}),

  // Year-end, reports, dashboard
  promoteClass: (input: { classId: string; nextClassId: string | null; repeatStudentIds: string[] }) =>
    post<Promotion>('/promotions', input),
  getReportCard: (studentId: string, termId?: string) => get<ReportCard>(`/students/${studentId}/report-card${query({ termId })}`),

  // Reports built in the background (online only)
  requestReport: (input: { kind: 'report_cards' | 'fee_statements'; termId?: string; classId?: string | null }) =>
    post<QueuedReport>('/reports/jobs', input),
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
    post<SentNotice>('/notices', input),

  getResultsPublication: (termId: string) => get<ResultsPublication>(`/terms/${termId}/publication`),
  publishResults: (termId: string) => post<AskedReport>(`/terms/${termId}/publish-results`),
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
  // Needs to know the current term, from /school.
  if (features.includes('billing')) await refreshTermBills().catch(() => {})
}
