'use client'
import { useState, useEffect } from 'react'
import { CheckCircle2, Download, Loader, XCircle } from 'lucide-react'
import { averageOf, gradeOf } from '@sms/shared/gradebook'
import { api, Class, Student } from '@/lib/api'
import { tidyName } from '@/lib/utils'
import { TermSelect, useSelectedTerm, useTerms } from '@/lib/terms'
import { formatDate, titleCase } from '@/lib/format'

interface Props {
  type: 'report-card' | 'class-list' | 'fee-invoice' | 'transcript'
  classes: Class[]
  schoolName: string
}

/** Saves PDF bytes the way jsPDF's doc.save() does. */
function savePdf(bytes: Uint8Array, fileName: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = fileName.replace(/[\\/:*?"<>|]+/g, '-')
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

export default function ReportActions({ type, classes, schoolName }: Props) {
  const [selectedClass, setSelectedClass] = useState('')
  const [selectedStudent, setSelectedStudent] = useState('')
  const [students, setStudents] = useState<Student[]>([])
  const [termId, setTermId] = useSelectedTerm()
  const { termById } = useTerms()
  const selectedTerm = termById(termId)
  const term = selectedTerm?.name ?? ''
  const year = selectedTerm?.academicYearName ?? ''

  useEffect(() => {
    if (type === 'transcript' && selectedClass) {
      api.getStudents({ classId: selectedClass, status: 'all' }).then(setStudents).catch(() => {})
    }
  }, [type, selectedClass])

  const [loading, setLoading] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function handleGenerate() {
    if (!selectedClass) { setMsg({ ok: false, text: 'Please select a class' }); return }
    if (type === 'transcript' && !selectedStudent) { setMsg({ ok: false, text: 'Please select a student' }); return }
    setLoading(true); setMsg(null)
    try {
      if (type === 'class-list') await generateClassList(selectedClass)
      else if (type === 'report-card') await generateReportCards(selectedClass)
      else if (type === 'fee-invoice') await generateFeeInvoices(selectedClass)
      else if (type === 'transcript') await generateTranscript(selectedStudent)
      setMsg({ ok: true, text: 'PDF made and downloaded' })
    } catch (e: unknown) {
      setMsg({ ok: false, text: `Could not make the PDF: ${e instanceof Error ? e.message : String(e)}` })
    } finally { setLoading(false) }
  }

  async function generateClassList(classId: string) {
    const students = await api.getStudents({ classId })
    const cls = classes.find(c => c.id === classId)
    const { newPdf } = await import('@sms/reports/pdf')
    const autoTable = (await import('jspdf-autotable')).default
    const doc = newPdf()
    const pw = doc.internal.pageSize.getWidth()
    doc.setFillColor(92, 15, 15)
    doc.rect(0, 0, pw, 28, 'F')
    doc.setFillColor(201, 168, 76); doc.rect(0, 28, pw, 2, 'F')
    doc.setTextColor(201, 168, 76)
    doc.setFontSize(16); doc.setFont('helvetica', 'bold')
    doc.text(schoolName.toUpperCase(), pw / 2, 11, { align: 'center' })
    doc.setFontSize(10); doc.setFont('helvetica', 'normal')
    doc.setTextColor(255, 255, 255)
    doc.text(`CLASS LIST — ${cls?.name} — Academic Year ${year}`, pw / 2, 21, { align: 'center' })
    doc.setTextColor(44, 10, 10)
    doc.setFontSize(9)
    doc.text(`Total Students: ${students.length}`, 14, 38)
    doc.text(`Date: ${new Date().toLocaleDateString('en-GH')}`, pw - 14, 38, { align: 'right' })
    autoTable(doc, {
      startY: 44,
      head: [['#', 'Student ID', 'Full Name', 'Gender', 'Class', 'Parent/Guardian']],
      body: students.map((s, i) => [i + 1, s.studentNo, tidyName(s.name), titleCase(s.gender), s.className, s.parentName ? tidyName(s.parentName) : '—']),
      theme: 'grid',
      headStyles: { fillColor: [92, 15, 15], textColor: [201, 168, 76], fontSize: 9 },
      bodyStyles: { fontSize: 9, textColor: [44, 10, 10] },
      alternateRowStyles: { fillColor: [253, 245, 240] },
      margin: { left: 14, right: 14 },
    })
    doc.save(`class-list-${cls?.name}-${year}.pdf`)
  }

  // The same templates the server uses for whole-school reports (@sms/reports).
  async function generateReportCards(classId: string) {
    const students = await api.getStudents({ classId })
    if (students.length === 0) throw new Error('No students in this class')
    const cards = await Promise.all(students.map((s) => api.getReportCard(s.id, termId)))
    const { reportCardsPdf } = await import('@sms/reports/report-cards')
    savePdf(reportCardsPdf(cards), `report-cards-${students[0]?.className || classId}-${term}-${year}.pdf`)
  }

  // One page per invoice for the class and term.
  async function generateFeeInvoices(classId: string) {
    const invoices = await api.getInvoices({ classId, termId })
    if (invoices.length === 0) throw new Error('No invoices for this class and term. Bill the class from Billing first.')
    const details = await Promise.all(invoices.map(i => api.getInvoice(i.id)))
    const cls = classes.find(c => c.id === classId)
    const { feeStatementsPdf } = await import('@sms/reports/fee-statements')
    const statements = details.map((inv) => ({
      invoiceNo: inv.invoiceNo, studentName: inv.studentName, studentNo: inv.studentNo, className: cls?.name ?? inv.className,
      termName: term, academicYear: year, lines: inv.lines, totalMinor: inv.totalMinor, paidMinor: inv.paidMinor,
      creditUsedMinor: (inv.credits ?? []).reduce((n, c) => n + c.amountMinor, 0),
    }))
    savePdf(feeStatementsPdf(schoolName, statements), `fee-invoices-${cls?.name || classId}-${term}-${year}.pdf`)
  }

  async function generateTranscript(studentId: string) {
    const allResults = await api.getResults({ studentId, allTerms: true })
    if (allResults.length === 0) throw new Error('No results found for this student')
    const { newPdf } = await import('@sms/reports/pdf')
    const autoTable = (await import('jspdf-autotable')).default
    const doc = newPdf()
    const pw = doc.internal.pageSize.getWidth()

    const CRIMSON:     [number, number, number] = [92,  15,  15]
    const CRIMSON_MID: [number, number, number] = [139, 26,  26]
    const GOLD:        [number, number, number] = [201, 168, 76]
    const GOLD_PALE:   [number, number, number] = [253, 245, 240]
    const TEXT:        [number, number, number] = [44,  10,  10]

    const student = await api.getStudent(studentId)
    const M = 14

    // ── Header ──────────────────────────────────────────────
    doc.setFillColor(...CRIMSON)
    doc.rect(0, 0, pw, 30, 'F')
    doc.setFillColor(...GOLD)
    doc.rect(0, 30, pw, 1, 'F')
    doc.setTextColor(...GOLD); doc.setFontSize(14); doc.setFont('helvetica', 'bold')
    doc.text(schoolName.toUpperCase(), pw / 2, 12, { align: 'center' })
    doc.setFontSize(9); doc.setFont('helvetica', 'normal'); doc.setTextColor(255, 255, 255)
    doc.text('OFFICIAL ACADEMIC TRANSCRIPT', pw / 2, 21, { align: 'center' })
    doc.setFontSize(7.5)
    doc.text(`Issued: ${new Date().toLocaleDateString('en-GH')}`, pw / 2, 28, { align: 'center' })

    // ── Student info box ─────────────────────────────────────
    doc.setFillColor(...GOLD_PALE)
    doc.rect(M, 36, pw - M * 2, 22, 'F')
    doc.setDrawColor(...GOLD); doc.setLineWidth(0.3)
    doc.rect(M, 36, pw - M * 2, 22, 'S')
    doc.setFontSize(8)
    const infoL: [string, string][] = [
      ['Full Name:', tidyName(student.name)],
      ['Student ID:', student.studentNo],
      ['Class:', student.className],
    ]
    const infoR: [string, string][] = [
      ['Gender:', titleCase(student.gender)],
      ['Date of Birth:', formatDate(student.dateOfBirth)],
      ['Status:', titleCase(student.status)],
    ]
    infoL.forEach(([k, v], i) => {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID); doc.text(k, M + 3, 43 + i * 5.5)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT); doc.text(String(v), M + 30, 43 + i * 5.5)
    })
    infoR.forEach(([k, v], i) => {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID); doc.text(k, 110, 43 + i * 5.5)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT); doc.text(String(v), 135, 43 + i * 5.5)
    })

    // ── Group results by year -> term ──────────────────────────
    const grouped: Record<string, Record<string, typeof allResults>> = {}
    for (const r of allResults) {
      if (!grouped[r.academicYearName]) grouped[r.academicYearName] = {}
      if (!grouped[r.academicYearName][r.termName]) grouped[r.academicYearName][r.termName] = []
      grouped[r.academicYearName][r.termName].push(r)
    }

    let curY = 64
    const TERM_ORDER = ['Term 1', 'Term 2', 'Term 3']
    const sortedYears = Object.keys(grouped).sort()

    for (const yr of sortedYears) {
      // Year heading
      if (curY > 260) { doc.addPage(); curY = 14 }
      doc.setFillColor(...CRIMSON); doc.rect(M, curY, pw - M * 2, 7, 'F')
      doc.setTextColor(...GOLD); doc.setFontSize(8); doc.setFont('helvetica', 'bold')
      doc.text(`Academic Year: ${yr}`, M + 4, curY + 5)
      curY += 9

      const sortedTerms = TERM_ORDER.filter(t => grouped[yr][t])
      for (const trm of sortedTerms) {
        const rows = grouped[yr][trm]
        const avg = averageOf(rows.map(r => r.total)) ?? 0
        const overallGrade = gradeOf(avg).grade

        // Term sub-heading
        if (curY > 260) { doc.addPage(); curY = 14 }
        doc.setFillColor(245, 235, 215); doc.rect(M, curY, pw - M * 2, 6, 'F')
        doc.setDrawColor(...GOLD); doc.setLineWidth(0.2)
        doc.rect(M, curY, pw - M * 2, 6, 'S')
        doc.setTextColor(...CRIMSON_MID); doc.setFontSize(7.5); doc.setFont('helvetica', 'bold')
        doc.text(trm, M + 4, curY + 4.2)
        doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT)
        doc.text(`${rows.length} subject${rows.length !== 1 ? 's' : ''}   Avg: ${avg.toFixed(1)}%   Overall Grade: ${overallGrade}`, M + 24, curY + 4.2)
        curY += 7

        autoTable(doc, {
          startY: curY,
          head: [['Subject', 'CA /50', 'Exam /50', 'Total /100', 'Grade', 'Remark']],
          body: rows.map(r => [
            r.subjectName,
            r.ca.toFixed(1),
            (r.exam / 2).toFixed(1),
            r.total.toFixed(1),
            r.grade,
            r.remark ?? '',
          ]),
          theme: 'grid',
          headStyles: { fillColor: CRIMSON_MID, textColor: GOLD, fontSize: 7.5, fontStyle: 'bold', cellPadding: 1.8 },
          bodyStyles: { fontSize: 7.5, textColor: TEXT, cellPadding: 1.8 },
          alternateRowStyles: { fillColor: GOLD_PALE },
          columnStyles: {
            0: { cellWidth: 60 },
            1: { cellWidth: 20, halign: 'center' },
            2: { cellWidth: 20, halign: 'center' },
            3: { cellWidth: 24, halign: 'center' },
            4: { cellWidth: 14, halign: 'center' },
            5: { cellWidth: 'auto' },
          },
          margin: { left: M, right: M },
          tableWidth: pw - M * 2,
        })
        curY = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? curY + 20) + 5
      }
      curY += 3
    }

    // ── Signature / seal area ────────────────────────────────
    if (curY > 260) { doc.addPage(); curY = 14 }
    curY += 4
    doc.setDrawColor(...GOLD); doc.setLineWidth(0.3)
    doc.line(M, curY + 14, M + 55, curY + 14)
    doc.line(pw - M - 55, curY + 14, pw - M, curY + 14)
    doc.setFontSize(7); doc.setFont('helvetica', 'normal'); doc.setTextColor(...CRIMSON_MID)
    doc.text("Headteacher's Signature", M, curY + 18)
    doc.text('School Stamp / Seal', pw - M - 55, curY + 18)

    // ── Footer ───────────────────────────────────────────────
    const ph = doc.internal.pageSize.getHeight()
    const pages = doc.getNumberOfPages()
    for (let p = 1; p <= pages; p++) {
      doc.setPage(p)
      doc.setFontSize(6.5); doc.setTextColor(160, 100, 100); doc.setFont('helvetica', 'italic')
      doc.text(`${schoolName} — Official Academic Transcript — ${tidyName(student.name)}`, pw / 2, ph - 6, { align: 'center' })
      doc.text(`Page ${p} of ${pages}`, pw - M, ph - 6, { align: 'right' })
    }

    doc.save(`transcript-${tidyName(student.name).replace(/\s+/g, '-')}-${student.studentNo}.pdf`)
  }

  const labelStyle: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 5, letterSpacing: '0.04em' }
  const selectStyle: React.CSSProperties = { padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none' }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'flex-end' }}>
        <div>
          <label style={labelStyle}>Class *</label>
          <select style={{ ...selectStyle, width: 200 }} value={selectedClass} onChange={e => { setSelectedClass(e.target.value); setSelectedStudent('') }}>
            <option value="">Select class…</option>
            {classes.map(c => <option key={c.id} value={c.id}>{c.name} ({c.studentCount} students)</option>)}
          </select>
        </div>
        {type === 'transcript' && selectedClass && (
          <div>
            <label style={labelStyle}>Student *</label>
            <select style={{ ...selectStyle, width: 220 }} value={selectedStudent} onChange={e => setSelectedStudent(e.target.value)}>
              <option value="">Select student…</option>
              {students.map(s => <option key={s.id} value={s.id}>{s.name} ({s.studentNo})</option>)}
            </select>
          </div>
        )}
        {type !== 'class-list' && type !== 'transcript' && (
          <>
            <div>
              <label style={labelStyle}>Term</label>
              <TermSelect value={termId} onChange={setTermId} style={{ ...selectStyle, width: 220 }} />
            </div>
          </>
        )}
        <button onClick={handleGenerate} disabled={loading} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 20px', background: loading ? 'var(--surface-2)' : 'var(--navy)', color: loading ? 'var(--text-muted)' : 'var(--gold-pale)', border: loading ? '1px solid var(--border)' : 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: loading ? 'not-allowed' : 'pointer', boxShadow: loading ? 'none' : '0 2px 10px rgba(139,26,26,0.2)' }}>
          {loading ? <><Loader size={15} style={{ animation: 'spin 0.8s linear infinite' }} /> Generating PDF…</> : <><Download size={15} /> Generate & Download PDF</>}
        </button>
      </div>
      {msg && (
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderRadius: 9, background: msg.ok ? 'rgba(22,163,74,0.07)' : '#fef2f2', border: `1px solid ${msg.ok ? 'rgba(22,163,74,0.2)' : '#fecaca'}`, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: msg.ok ? '#15803d' : '#b91c1c' }}>
          {msg.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />} {msg.text}
        </div>
      )}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}
