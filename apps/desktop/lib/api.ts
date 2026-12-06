/**
 * lib/api.ts: every call the desktop app makes to the platform API.
 * Shapes match the server (see docs/api.md). IDs are UUID strings, money is in
 * pesewas (fields ending `Minor`), dates are 'YYYY-MM-DD'. Leaving out
 * `termId` means the school's current term.
 */
import { query, request } from './http'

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
  kind: 'absent' | 'fee_owed' | 'poor_performance' | 'unassigned_staff' | 'empty_class' | 'no_parent'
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
  getParents: (q?: string) => get<Parent[]>(`/parents${query({ q })}`),
  getParent: (id: string) => get<ParentDetail>(`/parents/${id}`),
  createParent: (input: ParentInput) => post<Parent>('/parents', input),
  updateParent: (id: string, input: Partial<ParentInput>) => patch<Parent>(`/parents/${id}`, input),
  deleteParent: (id: string) => del(`/parents/${id}`),

  getStaff: () => get<Staff[]>('/staff'),
  createStaff: (input: StaffInput) => post<Staff>('/staff', input),
  updateStaff: (id: string, input: Partial<StaffInput>) => patch<Staff>(`/staff/${id}`, input),
  deleteStaff: (id: string) => del(`/staff/${id}`),

  getStudents: (params: { classId?: string; parentId?: string; status?: StudentStatus | 'all'; q?: string } = {}) =>
    get<Student[]>(`/students${query(params)}`),
  getStudent: (id: string) => get<Student>(`/students/${id}`),
  createStudent: (input: StudentInput) => post<Student>('/students', input),
  updateStudent: (id: string, input: Partial<StudentInput> & { status?: StudentStatus }) => patch<Student>(`/students/${id}`, input),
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
  getCAEntries: (params: { classId?: string; subjectId?: string; studentId?: string; termId?: string }) =>
    get<CAEntry[]>(`/ca-entries${query(params)}`),
  addCAEntries: (input: { subjectId: string; termId?: string; assessmentType: string; maxScore: number; entries: { studentId: string; score: number }[] }) =>
    post<CAEntry[]>('/ca-entries', input),
  updateCAEntry: (id: string, input: { score: number; maxScore?: number }) => patch<CAEntry>(`/ca-entries/${id}`, input),
  deleteCAEntry: (id: string) => del(`/ca-entries/${id}`),
  getCAScores: (params: { classId?: string; subjectId?: string; studentId?: string; termId?: string }) =>
    get<CAScore[]>(`/ca-scores${query(params)}`),
  getResults: (params: { classId?: string; subjectId?: string; studentId?: string; termId?: string; allTerms?: boolean }) =>
    get<Result[]>(`/results${query(params)}`),
  saveResults: (input: { subjectId: string; termId?: string; entries: { studentId: string; ca: number; exam: number }[] }) =>
    put<Result[]>('/results', input),
  deleteResult: (id: string) => del(`/results/${id}`),

  // Attendance
  getAttendance: (classId: string, date: string) => get<AttendanceRow[]>(`/attendance${query({ classId, date })}`),
  saveAttendance: (input: { classId: string; date: string; termId?: string; records: { studentId: string; status: AttendanceStatus }[] }) =>
    put<{ saved: number }>('/attendance', input),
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
  getInvoices: (params: { termId?: string; classId?: string; studentId?: string; status?: 'paid' | 'part_paid' | 'unpaid' | 'all'; allTerms?: boolean } = {}) =>
    get<Invoice[]>(`/invoices${query(params)}`),
  getInvoice: (id: string) => get<InvoiceDetail>(`/invoices/${id}`),
  createInvoice: (input: { studentId: string; termId?: string; dueOn?: string | null; notes?: string | null; lines: { description: string; amountMinor: number; feeItemId?: string | null }[] }) =>
    post<Invoice>('/invoices', input),
  generateInvoices: (input: { termId?: string; classId?: string; dueOn?: string | null }) =>
    post<{ created: number }>('/invoices/generate', input),
  voidInvoice: (id: string, reason: string) => post<Invoice>(`/invoices/${id}/void`, { reason }),
  getPayments: (params: { studentId?: string; invoiceId?: string; termId?: string } = {}) =>
    get<Payment[]>(`/payments${query(params)}`),
  recordPayment: (input: { studentId: string; invoiceId?: string | null; amountMinor: number; method: PaymentMethod; paidAt?: string; notes?: string | null }) =>
    post<Payment>('/payments', input),
  reversePayment: (id: string, reason: string) => post<Payment>(`/payments/${id}/reverse`, { reason }),
  getFeeSummary: (params: { termId?: string; classId?: string } = {}) => get<FeeSummary>(`/fees/summary${query(params)}`),

  // Year-end, reports, dashboard
  promoteClass: (input: { classId: string; nextClassId: string | null; repeatStudentIds: string[] }) =>
    post<{ promoted: number; graduated: number; repeated: number }>('/promotions', input),
  getReportCard: (studentId: string, termId?: string) => get<ReportCard>(`/students/${studentId}/report-card${query({ termId })}`),
  getDashboard: (termId?: string) => get<Dashboard>(`/dashboard${query({ termId })}`),
  getNotifications: () => get<AppNotification[]>('/notifications'),
}
