/**
 * Shows changes that are still waiting to sync, on top of what the server (or
 * this computer's saved copy) returned, so the screen reflects the user's work
 * straight away.
 */
import { getGrade, getRemark } from '@sms/shared/grades'
import type { AttendanceRow, CAEntry, Class, Invoice, InvoiceDetail, Parent, Result, Student } from '../api'
import { pendingChanges } from './outbox'

export const PENDING_NUMBER = 'Pending sync'

type P = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : '')

export function filterStudents(rows: Student[], params: { classId?: string; parentId?: string; status?: string; q?: string }): Student[] {
  const status = params.status ?? 'active'
  const q = params.q?.trim().toLowerCase()
  return rows.filter((s) =>
    (!params.classId || s.classId === params.classId)
    && (!params.parentId || s.parentId === params.parentId)
    && (status === 'all' || s.status === status)
    && (!q || s.name.toLowerCase().includes(q) || s.studentNo.toLowerCase().includes(q)))
}

function studentFromCreate(p: P, classes: Class[], parents: Parent[]): Student {
  const parent = parents.find((x) => x.id === p.parentId)
  return {
    id: str(p.id), studentNo: PENDING_NUMBER, name: str(p.name), gender: p.gender === 'female' ? 'female' : 'male',
    dateOfBirth: str(p.dateOfBirth), phone: (p.phone as string) ?? null, address: (p.address as string) ?? null,
    photoUrl: (p.photoUrl as string) ?? null, status: 'active', admittedOn: str(p.admittedOn) || new Date().toISOString().slice(0, 10),
    createdAt: new Date().toISOString(), classId: str(p.classId),
    className: classes.find((c) => c.id === p.classId)?.name ?? '',
    parentId: (p.parentId as string) ?? null, parentName: parent?.name ?? null, parentPhone: parent?.phone ?? null, parentEmail: parent?.email ?? null,
  }
}

/**
 * Adds students whose admission is still waiting, and applies waiting edits.
 * `ctx.students` is the whole school: a list of one class gains the pupils
 * who are being moved into it.
 */
export function overlayStudents(rows: Student[], ctx: { students: Student[]; classes: Class[]; parents: Parent[] }, params?: Parameters<typeof filterStudents>[1]): Student[] {
  let out = rows.slice()
  for (const c of pendingChanges('student.create')) {
    if (!out.some((s) => s.id === c.payload.id)) out.push(studentFromCreate(c.payload, ctx.classes, ctx.parents))
  }
  for (const c of pendingChanges('student.update')) {
    const changes = (c.payload.changes ?? {}) as Partial<Student>
    if (params && !out.some((s) => s.id === c.payload.id)) out.push(...ctx.students.filter((s) => s.id === c.payload.id))
    const parent = ctx.parents.find((p) => p.id === changes.parentId)
    out = out.map((s) => s.id === c.payload.id
      ? {
          ...s, ...changes,
          ...(changes.classId ? { className: ctx.classes.find((k) => k.id === changes.classId)?.name ?? s.className } : {}),
          ...('parentId' in changes ? { parentName: parent?.name ?? null, parentPhone: parent?.phone ?? null, parentEmail: parent?.email ?? null } : {}),
        }
      : s)
  }
  return params ? filterStudents(out, params) : out
}

export function overlayParents(rows: Parent[]): Parent[] {
  let out = rows.slice()
  for (const c of pendingChanges('parent.create')) {
    const p = c.payload
    if (!out.some((x) => x.id === p.id)) {
      out.push({ id: str(p.id), name: str(p.name), phone: str(p.phone), email: (p.email as string) ?? null, address: (p.address as string) ?? null, photoUrl: (p.photoUrl as string) ?? null, studentCount: 0 })
    }
  }
  for (const c of pendingChanges('parent.update')) {
    out = out.map((x) => (x.id === c.payload.id ? { ...x, ...(c.payload.changes as Partial<Parent>) } : x))
  }
  return out
}

export const notMarked = (s: Student): AttendanceRow =>
  ({ studentId: s.id, studentName: s.name, studentNo: s.studentNo, id: null, status: null })

/**
 * The register for a class and day, including one still waiting to be sent.
 * `inClass` is who is in the class now: pupils who join or leave it in a
 * change that is still waiting are not on the server's register yet.
 */
export function overlayAttendance(rows: AttendanceRow[], inClass: Student[], classId: string, date: string): AttendanceRow[] {
  const moving = new Set([...pendingChanges('student.create'), ...pendingChanges('student.update')].map((c) => c.payload.id))
  const register = moving.size === 0 ? rows : [
    ...rows.filter((r) => !moving.has(r.studentId) || inClass.some((s) => s.id === r.studentId)),
    ...inClass.filter((s) => moving.has(s.id) && !rows.some((r) => r.studentId === s.id)).map(notMarked),
  ].sort((a, b) => a.studentName.localeCompare(b.studentName))
  const statuses = new Map<string, AttendanceRow['status']>()
  for (const c of pendingChanges('attendance.save')) {
    if (c.payload.classId !== classId || c.payload.date !== date) continue
    for (const r of c.payload.records as { studentId: string; status: AttendanceRow['status'] }[]) statuses.set(r.studentId, r.status)
  }
  return register.map((r) => (statuses.has(r.studentId) ? { ...r, status: statuses.get(r.studentId)! } : r))
}

export function overlayCAEntries(rows: CAEntry[], students: Student[], params: { subjectId?: string; termId?: string; classId?: string; studentId?: string }): CAEntry[] {
  const out = rows.slice()
  for (const c of pendingChanges('ca.add')) {
    const p = c.payload
    if (params.subjectId && p.subjectId !== params.subjectId) continue
    if (params.termId && p.termId && p.termId !== params.termId) continue
    for (const e of p.entries as { id: string; studentId: string; score: number }[]) {
      const s = students.find((x) => x.id === e.studentId)
      if (params.classId && s?.classId !== params.classId) continue
      if (params.studentId && e.studentId !== params.studentId) continue
      if (out.some((x) => x.id === e.id)) continue
      out.push({
        id: e.id, studentId: e.studentId, studentName: s?.name ?? '', studentNo: s?.studentNo ?? '', classId: s?.classId ?? '',
        subjectId: str(p.subjectId), subjectName: '', termId: str(p.termId), assessmentType: str(p.assessmentType),
        score: e.score, maxScore: Number(p.maxScore), createdAt: c.madeAt,
      })
    }
  }
  return out
}

/** Same formula as the server: total = CA + exam / 2. */
export function computeResult(ca: number, exam: number) {
  const total = Math.round((ca + exam / 2) * 100) / 100
  return { ca, exam, total, grade: getGrade(total), remark: getRemark(total) }
}

export function overlayResults(rows: Result[], students: Student[], params: { subjectId?: string; termId?: string; classId?: string; studentId?: string }): Result[] {
  let out = rows.slice()
  for (const c of pendingChanges('result.save')) {
    const p = c.payload
    if (params.subjectId && p.subjectId !== params.subjectId) continue
    if (params.termId && p.termId && p.termId !== params.termId) continue
    for (const e of p.entries as { studentId: string; ca: number; exam: number }[]) {
      if (params.studentId && e.studentId !== params.studentId) continue
      const values = computeResult(e.ca, e.exam)
      const existing = out.find((r) => r.studentId === e.studentId && r.subjectId === p.subjectId && (!p.termId || r.termId === p.termId))
      if (existing) {
        out = out.map((r) => (r === existing ? { ...r, ...values } : r))
      } else {
        const s = students.find((x) => x.id === e.studentId)
        if (params.classId && s?.classId !== params.classId) continue
        out.push({
          id: `pending-${c.opId}-${e.studentId}`, studentId: e.studentId, studentName: s?.name ?? '', studentNo: s?.studentNo ?? '',
          subjectId: str(p.subjectId), subjectName: '', subjectCode: '', classId: s?.classId ?? '', className: s?.className ?? '',
          termId: str(p.termId), termName: '', termSequence: 0, academicYearName: '', ...values,
        })
      }
    }
  }
  return out
}

function pendingPaymentsFor(invoiceId: string) {
  return pendingChanges('payment.record').filter((c) => c.payload.invoiceId === invoiceId)
}

/** Invoice balances including payments still waiting to be sent. */
export function overlayInvoices<T extends Invoice>(rows: T[]): T[] {
  return rows.map((i) => {
    const paid = pendingPaymentsFor(i.id).reduce((sum, c) => sum + Number(c.payload.amountMinor), 0)
    return paid ? { ...i, paidMinor: i.paidMinor + paid, balanceMinor: i.balanceMinor - paid } : i
  })
}

export function overlayInvoiceDetail(detail: InvoiceDetail): InvoiceDetail {
  // The server may already have one whose answer has not arrived.
  const pending = pendingPaymentsFor(detail.id).filter((c) => !detail.payments.some((p) => p.id === c.payload.id))
  if (pending.length === 0) return detail
  const paid = pending.reduce((sum, c) => sum + Number(c.payload.amountMinor), 0)
  return {
    ...detail, paidMinor: detail.paidMinor + paid, balanceMinor: detail.balanceMinor - paid,
    payments: [...detail.payments, ...pending.map((c) => ({
      id: str(c.payload.id), receiptNo: PENDING_NUMBER, studentId: str(c.payload.studentId), invoiceId: detail.id,
      amountMinor: Number(c.payload.amountMinor), method: c.payload.method as InvoiceDetail['payments'][number]['method'],
      status: 'pending' as const, isProvisional: true, paidAt: c.madeAt, notes: (c.payload.notes as string) ?? null,
    }))],
  }
}
