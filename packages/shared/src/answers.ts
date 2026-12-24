/**
 * Every answer the server gives, described once. The desktop and the parents'
 * app take their types from here, and the server's tests check each answer
 * they get against it (apps/api/test/helpers.ts), so none of the three can
 * change alone. docs/api.md says what the routes do.
 *
 * Only tests run these checks. Neither the live server nor the apps do: a
 * mistake here must never stop a school. Apps use `import type`, so none of
 * this file, nor zod, ends up in them.
 */
import { z } from 'zod'

const id = z.uuid()
const text = z.string()
/** Whole pesewas. */
const minor = z.int()
const count = z.int().min(0)
/** "2026-12-24" */
const day = z.iso.date()
/** "2026-12-24T08:00:00.000Z" */
const time = z.iso.datetime()

/** Fields added by `added`, for the tests: the server must send them. */
export const ADDED = new WeakSet<z.ZodType>()

/**
 * A field that came later. The server always sends it, but an answer kept on a
 * computer or phone from before may lack it, so to the apps it is optional.
 */
function added<S extends z.ZodType>(schema: S) {
  const later = schema.optional()
  ADDED.add(later)
  return later
}

// ── Signing in ───────────────────────────────────────────────────────────────

const staffRole = z.enum(['school_admin', 'teacher', 'accountant'])
const appRole = z.enum(['admin', 'teacher', 'accountant']).nullable()
const schoolStatus = z.enum(['trial', 'active', 'past_due', 'suspended', 'closed'])
const tokens = z.object({ accessToken: text, accessTokenExpiresIn: z.int(), refreshToken: text })

const sessionUser = z.object({ id, name: text, email: text.nullable(), role: staffRole, appRole, features: z.array(text) })
const sessionSchool = z.object({ id, code: text, name: text, status: schoolStatus })
const session = tokens.extend({ user: sessionUser, school: sessionSchool })
const parentSession = tokens.extend({ parent: z.object({ id, name: text }) })
export type SessionUser = z.infer<typeof sessionUser>
export type SessionSchool = z.infer<typeof sessionSchool>
export type SessionAnswer = z.infer<typeof session>
export type ParentSessionAnswer = z.infer<typeof parentSession>

// ── School and calendar ──────────────────────────────────────────────────────

const savedSchool = z.object({
  id, code: text, name: text, motto: text.nullable(), address: text.nullable(), phone: text.nullable(), email: text.nullable(), logoUrl: text.nullable(),
  reportNextTermName: text.nullable(), reportNextTermFeeMinor: minor,
})
const dates = z.object({ startsOn: day.nullable(), endsOn: day.nullable() })
const termSummary = dates.extend({ id, name: text, sequence: z.int(), academicYearId: id, academicYearName: text })
const school = savedSchool.extend({ timezone: text, currency: text, status: schoolStatus, trialEndsAt: time.nullable(), currentTerm: termSummary.nullable() })
const term = dates.extend({ id, academicYearId: id, name: text, sequence: z.int(), isCurrent: z.boolean() })
const academicYear = dates.extend({ id, name: text, terms: z.array(term) })
export type School = z.infer<typeof school>
export type SavedSchool = z.infer<typeof savedSchool>
export type TermSummary = z.infer<typeof termSummary>
export type Term = z.infer<typeof term>
export type AcademicYear = z.infer<typeof academicYear>

// ── Classes and subjects ─────────────────────────────────────────────────────

const subject = z.object({ id, name: text, code: text })
const savedClass = z.object({ id, name: text, level: text, section: text.nullable() })
const schoolClass = savedClass.extend({ studentCount: count, classTeachers: z.array(z.object({ id, name: text })), subjects: z.array(subject) })
export type Subject = z.infer<typeof subject>
export type SavedClass = z.infer<typeof savedClass>
export type Class = z.infer<typeof schoolClass>

// ── People ───────────────────────────────────────────────────────────────────

const studentStatus = z.enum(['active', 'graduated', 'transferred', 'withdrawn'])
const gender = z.enum(['male', 'female'])
const student = z.object({
  id, studentNo: text, name: text, gender, dateOfBirth: day, phone: text.nullable(), address: text.nullable(), photoUrl: text.nullable(),
  status: studentStatus,
  admittedOn: day,
  /** Their last day. Null for a pupil at the school, and for some who graduated long ago. */
  leftOn: day.nullable(),
  leavingNote: text.nullable(),
  createdAt: time,
  classId: id, className: text,
  parentId: id.nullable(), parentName: text.nullable(), parentPhone: text.nullable(), parentEmail: text.nullable(),
})
export type StudentStatus = z.infer<typeof studentStatus>
export type Student = z.infer<typeof student>

const savedParent = z.object({ id, name: text, phone: text, email: text.nullable(), address: text.nullable(), photoUrl: text.nullable() })
const parent = savedParent.extend({ studentCount: count })
const parentDetail = savedParent.extend({ students: z.array(z.object({ id, studentNo: text, name: text, status: studentStatus, classId: id, className: text })) })
export type SavedParent = z.infer<typeof savedParent>
export type ParentRow = z.infer<typeof parent>

const savedStaff = z.object({
  id, staffNo: text, name: text, jobTitle: text, phone: text.nullable(), email: text.nullable(), subject: text.nullable(), classId: id.nullable(), userId: id.nullable(),
})
const accountStatus = z.enum(['active', 'disabled'])
const staff = savedStaff.extend({ className: text.nullable(), loginRole: staffRole.nullable(), loginStatus: accountStatus.nullable() })
export type StaffRole = z.infer<typeof staffRole>
export type SavedStaff = z.infer<typeof savedStaff>
export type Staff = z.infer<typeof staff>

const appUser = z.object({
  id, name: text, email: text.nullable(), role: staffRole, appRole, status: accountStatus, lastLoginAt: time.nullable(), createdAt: time,
  staffId: id.nullable(), staffNo: text.nullable(),
})
const device = z.object({
  id, name: text, platform: text, appVersion: text.nullable(), lastSeenAt: time.nullable(), revokedAt: time.nullable(), createdAt: time, activatedByName: text.nullable(),
})
export type AppUser = z.infer<typeof appUser>
export type Device = z.infer<typeof device>

// ── Marks and attendance ─────────────────────────────────────────────────────

const savedCaEntry = z.object({ id, studentId: id, subjectId: id, termId: id, assessmentType: text, score: z.number(), maxScore: z.number() })
const caEntry = savedCaEntry.extend({ studentName: text, studentNo: text, classId: id, subjectName: text, createdAt: time })
const mark = { ca: z.number(), exam: z.number(), total: z.number(), grade: text, remark: text.nullable() }
const result = z.object({
  id, studentId: id, studentName: text, studentNo: text, subjectId: id, subjectName: text, subjectCode: text, classId: id, className: text,
  termId: id, termName: text, termSequence: z.int(), academicYearName: text, ...mark,
})
export type CAEntry = z.infer<typeof caEntry>
export type Result = z.infer<typeof result>

const attendanceStatus = z.enum(['present', 'absent', 'late', 'excused'])
const attendanceCounts = z.object({ totalDays: count, present: count, absent: count, late: count, excused: count })
const attendanceRow = z.object({ studentId: id, studentName: text, studentNo: text, id: id.nullable(), status: attendanceStatus.nullable() })
const classAttendanceRow = attendanceCounts.extend({ studentId: id, studentName: text, studentNo: text })
export type AttendanceStatus = z.infer<typeof attendanceStatus>
export type AttendanceCounts = z.infer<typeof attendanceCounts>
export type AttendanceRow = z.infer<typeof attendanceRow>
export type ClassAttendanceRow = z.infer<typeof classAttendanceRow>

// ── Fees ─────────────────────────────────────────────────────────────────────

const savedFeeItem = z.object({ id, name: text, amountMinor: minor, termId: id, classId: id.nullable(), isActive: z.boolean() })
const feeItem = savedFeeItem.extend({ className: text.nullable() })
export type FeeItem = z.infer<typeof feeItem>

const invoice = z.object({
  id, invoiceNo: text, status: z.enum(['draft', 'issued', 'void']), issuedAt: time.nullable(), dueOn: day.nullable(), notes: text.nullable(),
  termId: id, termName: text, studentId: id, studentName: text, studentNo: text, classId: id, className: text,
  totalMinor: minor, paidMinor: minor, balanceMinor: minor,
})
export type Invoice = z.infer<typeof invoice>

const handMethod = z.enum(['cash', 'mobile_money', 'bank_transfer', 'cheque', 'other'])
const paymentMethod = z.enum([...handMethod.options, 'card'])
const paymentStatus = z.enum(['pending', 'success', 'failed', 'reversed'])
const payment = {
  id, receiptNo: text.nullable(), invoiceId: id.nullable(), amountMinor: minor, method: paymentMethod, status: paymentStatus, isProvisional: z.boolean(),
  paidAt: time, notes: text.nullable(),
}
const whereItWent = {
  /** The other bills that credit from this payment is paying. */
  usedOn: added(z.array(z.object({ invoiceId: id, invoiceNo: text, amountMinor: minor }))),
  /** What the school gave back of it to the parent. */
  givenBack: added(z.array(z.object({ id, amountMinor: minor, method: handMethod, givenOn: day, reason: text }))),
}
/** Set for payments made online through Paystack. */
const paystackReference = text.nullable()
const savedPayment = z.object({ ...payment, studentId: id, currency: text })
const billPayment = z.object({ ...payment, paystackReference, ...whereItWent })
const paymentRow = z.object({ ...payment, studentId: id, studentName: text, studentNo: text, invoiceNo: text.nullable(), currency: text, paystackReference, ...whereItWent })
/** The ways money changes hands at the school; `card` only comes from paying online. */
export type PaymentMethod = z.infer<typeof handMethod>
export type SavedPayment = z.infer<typeof savedPayment>
export type PaymentRow = z.infer<typeof paymentRow>

/** Credit that was used on a bill, and the payment it came from. */
const billCredit = z.object({ id, amountMinor: minor, paymentId: id, receiptNo: text.nullable(), usedAt: time })
const invoiceDetail = invoice.extend({
  lines: z.array(z.object({ id, feeItemId: id.nullable(), description: text, amountMinor: minor })),
  payments: z.array(billPayment),
  credits: added(z.array(billCredit)),
  /** Credit the pupil still has, from any of their bills and payments. */
  pupilCreditMinor: added(minor),
})
export type BillCredit = z.infer<typeof billCredit>
export type InvoiceDetailAnswer = z.infer<typeof invoiceDetail>

/** A payment as the server describes it to someone who must recognise it. */
const recordedPayment = z.object({
  id, receiptNo: text.nullable(), amountMinor: minor, method: paymentMethod, paidAt: time, recordedBy: text.nullable(), online: z.boolean(),
  invoiceId: id.nullable(), invoiceNo: text.nullable(),
})
/** Two payments that may be the same money: `payment` arrived after `other`. */
const duplicatePayment = z.object({ studentId: id, studentName: text, studentNo: text, payment: recordedPayment, other: recordedPayment })
export type RecordedPayment = z.infer<typeof recordedPayment>
export type DuplicatePayment = z.infer<typeof duplicatePayment>

const feeTotals = z.object({ totalMinor: minor, collectedMinor: minor, outstandingMinor: minor, overpaidMinor: minor })

// ── Paying online ────────────────────────────────────────────────────────────

const pricing = z.object({ commissionPercent: z.number(), paystackPercent: z.number() })
/** Where the school's online fee payments are paid out (a Paystack subaccount). */
const payoutAccount = z.object({
  kind: z.enum(['bank', 'mobile_money']), bankCode: text, bankName: text,
  /** Only the last 4 digits are shown. */
  accountNumber: text, accountName: text, isActive: z.boolean(),
})
const payoutInfo = z.object({
  /** False when the server has no Paystack key: online payment is unavailable. */
  paymentsEnabled: z.boolean(),
  pricing, account: payoutAccount.nullable(),
})
const payoutBank = z.object({ name: text, code: text, type: text.nullable() })
/** What a parent pays online: the amount toward the invoice plus Paystack's fee. */
const onlinePrice = z.object({ amountMinor: minor, feeMinor: minor, commissionMinor: minor, chargedMinor: minor })
const onlineCheckout = z.object({ reference: text, authorizationUrl: z.url(), amountMinor: minor, feeMinor: minor, chargedMinor: minor })
/** What each answer means to the payer is in checkout.ts. */
const checkoutAnswer = z.object({
  /** The school's record: pending until Paystack confirms it, or the daily check closes it. */
  status: z.enum(['pending', 'success', 'failed', 'abandoned']),
  receiptNo: text.nullable(),
  /** Paystack's own word for the payment right now ('abandoned', 'ongoing', 'success', …), when the server asked it. */
  paystackStatus: text.nullable(),
  /** The part of the payment the bill no longer needed, kept as credit for the pupil. */
  creditMinor: minor,
})
const dayCheck = z.object({
  day, checked: count, matched: count, fixed: count,
  problems: z.array(z.object({ kind: z.enum(['not_recorded', 'amount_mismatch', 'not_on_paystack', 'refunded_on_paystack']), reference: text, detail: text })),
})
const feeReconciliation = dayCheck.extend({ ranAt: time })
export type PayoutAccount = z.infer<typeof payoutAccount>
export type PayoutInfo = z.infer<typeof payoutInfo>
export type PayoutBank = z.infer<typeof payoutBank>
export type OnlinePrice = z.infer<typeof onlinePrice>
export type OnlineCheckout = z.infer<typeof onlineCheckout>
export type CheckoutAnswer = z.infer<typeof checkoutAnswer>
export type FeeReconciliation = z.infer<typeof feeReconciliation>

// ── The school's own subscription ────────────────────────────────────────────

const plan = z.object({
  id, code: text, name: text, priceMinor: minor, currency: text, billingInterval: z.enum(['monthly', 'quarterly', 'termly', 'biannually', 'annually']),
  seatLimit: z.int(), deviceLimit: z.int(),
  /** Null: no limit. */
  studentLimit: z.int().nullable(),
})
const billingSummary = z.object({
  access: z.enum(['full', 'read_only', 'locked', 'suspended']),
  /** When the trial or the paid period ends (or ended). */
  endsAt: time.nullable(),
  /** When the account locks if not renewed by then. */
  lockedFrom: time.nullable(),
  plan: plan.extend({ isTrial: z.boolean() }),
  usage: z.object({ seats: count, devices: count, students: count }),
  /** False until the platform has Paystack set up. */
  paymentsEnabled: z.boolean(),
})
const subscriptionPaymentStatus = z.enum(['pending', 'success', 'failed', 'abandoned'])
const subscriptionPayment = z.object({
  id, reference: text, amountMinor: minor, currency: text, status: subscriptionPaymentStatus, channel: text.nullable(),
  paidAt: time.nullable(), periodStart: time.nullable(), periodEnd: time.nullable(), createdAt: time, planName: text,
})
const subscriptionCheckout = z.object({ reference: text, authorizationUrl: z.url() })
const subscriptionCheck = z.object({ status: subscriptionPaymentStatus, billing: billingSummary })
export type Plan = z.infer<typeof plan>
export type BillingSummary = z.infer<typeof billingSummary>
export type SubscriptionPayment = z.infer<typeof subscriptionPayment>
export type SubscriptionCheckout = z.infer<typeof subscriptionCheckout>
export type SubscriptionCheck = z.infer<typeof subscriptionCheck>

// ── Reports, notices, dashboard ──────────────────────────────────────────────

const reportCard = z.object({
  school: savedSchool.omit({ id: true, code: true }),
  term: dates.extend({ id, name: text, sequence: z.int(), academicYear: text }),
  student: student.pick({ id: true, studentNo: true, name: true, gender: true, dateOfBirth: true, photoUrl: true, status: true, classId: true, className: true }),
  results: z.array(z.object({ subjectId: id, subject: text, subjectCode: text, ...mark })),
  average: z.number().nullable(), position: z.int().nullable(), classSize: count,
  /** The term's bills, and what is still owed from the terms before it. */
  billing: z.object({ totalMinor: minor, paidMinor: minor, owedMinor: minor, overpaidMinor: minor, earlierOwedMinor: minor }),
  attendance: attendanceCounts,
})
export type ReportCard = z.infer<typeof reportCard>

const jobStatus = z.enum(['queued', 'running', 'done', 'failed', 'expired'])
/** A report as it is asked for: report cards or fee statements for a class or the whole school, or publishing a term. */
const askedReport = z.object({ id, kind: z.enum(['report_cards', 'fee_statements', 'publish_report_cards']), status: jobStatus, termId: id, classId: id.nullable(), createdAt: time })
const progress = { progress: count, total: count, error: text.nullable(), finishedAt: time.nullable() }
const queuedReport = askedReport.extend({ ...progress, fileName: text.nullable(), fileSize: count.nullable() })
const reportJob = queuedReport.extend({
  termName: text,
  /** null: the whole school */
  className: text.nullable(),
})
/** Whether a term's results are published to parents, and the report cards made for it. */
const resultsPublication = z.object({
  termId: id, publishedAt: time.nullable(), reportCards: count,
  /** Marks changed since it was published: parents see them when it is published again. */
  changedMarks: count,
  job: z.object({ id, status: jobStatus, createdAt: time, ...progress }).nullable(),
})
export type ReportJob = z.infer<typeof reportJob>
export type AskedReport = z.infer<typeof askedReport>
export type QueuedReport = z.infer<typeof queuedReport>
export type ResultsPublication = z.infer<typeof resultsPublication>

const noticeKind = z.enum(['general', 'pta', 'event', 'emergency'])
/** A notice from the school to parents (shown in the parents' app; emergencies also texted). */
const savedNotice = z.object({ id, kind: noticeKind, title: text, body: text, classId: id.nullable(), pushSent: count, smsSent: count, smsFailed: count, createdAt: time })
const notice = savedNotice.extend({ className: text.nullable(), sentByName: text.nullable() })
const sentNotice = savedNotice.extend({ parentsReached: count, smsAvailable: z.boolean() })
export type Notice = z.infer<typeof notice>
export type SentNotice = z.infer<typeof sentNotice>

const dashboard = z.object({
  termId: id,
  totals: z.object({ students: count, parents: count, staff: count, classes: count }),
  gender: z.object({ male: count, female: count }),
  enrolmentByClass: z.array(z.object({ classId: id, className: text, students: count })),
  fees: feeTotals,
  feesByClass: z.array(feeTotals.extend({ classId: id, className: text, invoiceCount: count })),
  topStudents: z.array(z.object({ studentId: id, studentName: text, className: text, average: z.number() })),
})
/** Something the school should look at. `refId` is a pupil, a bill, …, or a payment's reference: it depends on the kind. */
const appNotification = z.object({
  id: text,
  kind: z.enum(['absent', 'fee_owed', 'fee_paid_online', 'payment_check', 'duplicate_payment', 'credit', 'poor_performance', 'unassigned_staff', 'empty_class', 'no_parent']),
  severity: z.enum(['info', 'warning', 'error']), title: text, body: text, refId: text, refName: text,
})
const promotion = z.object({ promoted: count, graduated: count, repeated: count })
export type Dashboard = z.infer<typeof dashboard>
export type AppNotification = z.infer<typeof appNotification>
export type Promotion = z.infer<typeof promotion>

// ── The parents' app ─────────────────────────────────────────────────────────

const child = z.object({
  id, name: text, studentNo: text, gender, photoUrl: text.nullable(), className: text, status: added(studentStatus), leftOn: added(day.nullable()),
  schoolId: id, schoolName: text, schoolCode: text, schoolLogoUrl: text.nullable(),
})
const me = z.object({ parent: z.object({ id, name: text, phone: text.nullable() }), children: z.array(child) })
const standing = { termId: id, termName: text, academicYear: text, average: z.number().nullable(), position: z.int().nullable(), classSize: count }
const childOverview = z.object({
  id, name: text, status: added(studentStatus), leftOn: added(day.nullable()),
  currentTerm: z.object({ id, name: text, academicYear: text }).nullable(),
  attendance: attendanceCounts.nullable(),
  /** Owed on all the child's bills, and money the school is keeping for them (fees.ts). */
  owedMinor: minor, creditMinor: minor,
  latestResults: z.object(standing).nullable(),
})
const childAttendance = z.object({
  term: z.object({ id, name: text }).nullable(), counts: attendanceCounts.nullable(), days: z.array(z.object({ date: day, status: attendanceStatus })),
})
/** Published marks, as they were when the school published them. */
const termResults = z.object({ ...standing, publishedAt: time, className: text, results: z.array(z.object({ subject: text, ...mark, grade: text.nullable() })), hasReportCard: z.boolean() })
const childInvoice = z.object({
  id, invoiceNo: text, termName: text, academicYear: text, issuedAt: time.nullable(), dueOn: day.nullable(), totalMinor: minor, paidMinor: minor, balanceMinor: minor,
  lines: z.array(z.object({ description: text, amountMinor: minor })),
  payments: z.array(z.object({
    receiptNo: text.nullable(), amountMinor: minor, method: paymentMethod, paidAt: time, online: z.boolean(),
    /** Credit from this payment that the school used on other bills. */
    usedOn: added(z.array(z.object({ invoiceNo: text, amountMinor: minor }))),
    /** What the school gave back of it. */
    givenBack: added(z.array(z.object({ amountMinor: minor, givenOn: day }))),
  })),
  /** Credit the school used on this bill, and the receipt of the payment it came from. */
  credits: added(z.array(z.object({ amountMinor: minor, receiptNo: text.nullable(), usedAt: time }))),
})
const childFees = z.object({
  onlinePayments: z.boolean(), pricing, invoices: z.array(childInvoice), creditMinor: minor,
  /** The payments the credit came from, and the bill each paid over (invoiceNo; none when it is on no bill). */
  credits: z.array(z.object({ amountMinor: minor, invoiceNo: text.nullable(), receiptNo: text.nullable(), paidAt: time.nullable() })),
  /** Money the school recorded giving back, newest first. */
  givenBack: added(z.array(z.object({ amountMinor: minor, method: handMethod, givenOn: day, receiptNo: text.nullable() }))),
})
const parentNotice = z.object({ id, kind: noticeKind, title: text, body: text, createdAt: time, schoolName: text, className: text.nullable() })
const reportCardLink = z.object({ url: z.url(), expiresAt: time })
const codeSent = z.object({ sent: z.boolean(), message: text })
export type Child = z.infer<typeof child>
export type Me = z.infer<typeof me>
export type ChildOverview = z.infer<typeof childOverview>
export type ChildAttendance = z.infer<typeof childAttendance>
export type TermResults = z.infer<typeof termResults>
export type ChildInvoice = z.infer<typeof childInvoice>
export type ChildFees = z.infer<typeof childFees>
export type ParentNotice = z.infer<typeof parentNotice>
export type ReportCardLink = z.infer<typeof reportCardLink>
export type CodeSent = z.infer<typeof codeSent>

// ── Saves ────────────────────────────────────────────────────────────────────

const recorded = z.object({ recorded: z.literal(true) })
/**
 * What /sync/push answers as the `result` of each kind of change. Sent again,
 * a change gets the answer that was stored for it, without the photo.
 */
export const SAVED = {
  'attendance.save': z.object({ saved: count, keptLater: z.array(id) }),
  'ca.add': z.array(savedCaEntry),
  'result.save': z.object({ saved: count }),
  'student.create': student,
  'student.update': student,
  'parent.create': savedParent,
  'parent.update': savedParent,
  'invoice.create': invoice,
  'payment.record': savedPayment,
  'payment.handBack': recorded,
  'payment.alreadyRecorded': recorded,
} as const
/** A result as it may arrive the second time. */
export type WithoutPhoto<T extends { photoUrl: string | null }> = Omit<T, 'photoUrl'> & Partial<Pick<T, 'photoUrl'>>

/** A pupil a change could not be saved for. */
const leftOut = z.object({
  studentId: id,
  /** null when the pupil is not on the school's records. */
  name: text.nullable(),
  /** moved: now in another class · left: not at the school any more · not_found: not on its records (never admitted, or deleted). */
  reason: z.enum(['moved', 'left', 'not_found']),
  className: text.nullable(),
})
export type LeftOut = z.infer<typeof leftOut>

const problem = z.object({ code: text, message: text, details: z.unknown().optional() })
const pushed = z.object({
  results: z.array(z.object({
    opId: id, status: z.enum(['applied', 'conflict', 'rejected', 'failed']), replayed: z.literal(true).optional(),
    /** See SAVED. */
    result: z.unknown().optional(),
    conflicts: z.array(z.unknown()).optional(), leftOut: z.array(leftOut).optional(), error: problem.optional(),
  })),
})

/** What the server answers instead when it can't do what was asked. */
export const ERROR = z.object({ error: problem })

// ── Every route ──────────────────────────────────────────────────────────────

/** Answers 204, with nothing in it. */
const NOTHING = 'nothing'
/** Answers with a file or a web page, not data. */
const PAGE = 'page'

/** What each route answers when all goes well. A route that isn't here fails the server's tests. */
export const ANSWERS: Record<string, z.ZodType | typeof NOTHING | typeof PAGE> = {
  'GET /health': z.object({ status: z.literal('ok') }),
  'GET /health/ready': z.object({ status: z.literal('ok'), database: z.literal('ok') }),

  'POST /signup': session,
  'POST /auth/login': session,
  'POST /auth/refresh': session,
  'POST /auth/logout': NOTHING,
  'GET /me': z.object({ user: sessionUser, school: sessionSchool.extend({ trialEndsAt: time.nullable() }) }),
  'PUT /me/password': session,

  'GET /school': school,
  'PUT /school': savedSchool,
  'GET /academic-years': z.array(academicYear),
  'POST /academic-years': academicYear,
  'PATCH /terms/:id': term,

  'GET /classes': z.array(schoolClass),
  'POST /classes': savedClass,
  'PATCH /classes/:id': savedClass,
  'DELETE /classes/:id': NOTHING,
  'PUT /classes/:id/subjects': z.array(subject),
  'GET /subjects': z.array(subject),
  'POST /subjects': subject,
  'PATCH /subjects/:id': subject,
  'DELETE /subjects/:id': NOTHING,

  'GET /students': z.array(student),
  'GET /students/:id': student,
  'DELETE /students/:id': NOTHING,
  'GET /students/:id/report-card': reportCard,
  'GET /parents': z.array(parent),
  'GET /parents/:id': parentDetail,
  'DELETE /parents/:id': NOTHING,
  'GET /staff': z.array(staff),
  'POST /staff': savedStaff,
  'PATCH /staff/:id': savedStaff,
  'DELETE /staff/:id': NOTHING,
  'GET /users': z.array(appUser),
  'POST /users': appUser,
  'PATCH /users/:id': appUser,
  'DELETE /users/:id': NOTHING,
  'PUT /users/:id/password': NOTHING,
  'GET /devices': z.array(device),
  'POST /devices/:id/revoke': NOTHING,

  'GET /ca-entries': z.array(caEntry),
  'PATCH /ca-entries/:id': savedCaEntry,
  'DELETE /ca-entries/:id': NOTHING,
  'GET /results': z.array(result),
  'DELETE /results/:id': NOTHING,
  'GET /attendance': z.array(attendanceRow),
  'GET /attendance/summary': attendanceCounts,
  'GET /attendance/class-summary': z.array(classAttendanceRow),

  'GET /fee-items': z.array(feeItem),
  'POST /fee-items': savedFeeItem,
  'PATCH /fee-items/:id': savedFeeItem,
  'DELETE /fee-items/:id': NOTHING,
  'GET /invoices': z.array(invoice),
  'GET /invoices/:id': invoiceDetail,
  'POST /invoices/generate': z.object({ created: count }),
  'POST /invoices/:id/void': invoice,
  'POST /invoices/:id/credit': invoice,
  'POST /credit-uses/:id/take-back': invoice,
  'GET /payments': z.array(paymentRow),
  'GET /payments/duplicates': z.array(duplicatePayment),
  'POST /payments/:id/not-duplicate': NOTHING,
  'POST /payments/:id/reverse': z.object({ id, receiptNo: text.nullable(), amountMinor: minor, status: paymentStatus }),
  'POST /payments/:id/give-back': NOTHING,
  'POST /give-backs/:id/undo': NOTHING,
  'GET /fees/summary': feeTotals.extend({ termId: id, invoiceCount: count }),

  'GET /payouts': payoutInfo,
  'GET /payouts/banks': z.array(payoutBank),
  'PUT /payouts': payoutAccount,
  'GET /fees/online-price': onlinePrice,
  'POST /fees/checkout': onlineCheckout,
  'POST /fees/checkouts/:reference/check': checkoutAnswer,
  'GET /fees/return': PAGE,
  'GET /fees/reconciliation': z.array(feeReconciliation),
  'POST /fees/reconciliation': dayCheck,

  'GET /billing': billingSummary,
  'GET /billing/plans': z.array(plan),
  'GET /billing/payments': z.array(subscriptionPayment),
  'POST /billing/checkout': subscriptionCheckout,
  'POST /billing/payments/:reference/check': subscriptionCheck,
  'GET /billing/return': PAGE,
  'POST /webhooks/paystack': z.object({ received: z.literal(true) }),

  'POST /reports/jobs': queuedReport,
  'GET /reports/jobs': z.array(reportJob),
  'GET /reports/jobs/:id/file': PAGE,
  'GET /terms/:id/publication': resultsPublication,
  'POST /terms/:id/publish-results': askedReport,
  'POST /terms/:id/unpublish-results': z.object({ termId: id, publishedAt: z.null() }),
  'POST /promotions': promotion,
  'GET /dashboard': dashboard,
  'GET /notifications': z.array(appNotification),
  'GET /notices': z.array(notice),
  'POST /notices': sentNotice,

  'POST /sync/push': pushed,

  'POST /parent/auth/request-code': codeSent,
  'POST /parent/auth/verify': parentSession,
  'POST /parent/auth/refresh': parentSession,
  'GET /parent/me': me,
  'GET /parent/children/:id': childOverview,
  'GET /parent/children/:id/attendance': childAttendance,
  'GET /parent/children/:id/results': z.array(termResults),
  'GET /parent/children/:id/report-cards/:termId': PAGE,
  'POST /parent/children/:id/report-cards/:termId/link': reportCardLink,
  'GET /parent/report-card-file': PAGE,
  'GET /parent/children/:id/fees': childFees,
  'POST /parent/invoices/:id/checkout': onlineCheckout,
  'POST /parent/checkouts/:reference/check': checkoutAnswer,
  'GET /parent/notices': z.array(parentNotice),
  'PUT /parent/push-token': z.object({ saved: z.literal(true) }),
  'DELETE /parent/push-token': NOTHING,
}
