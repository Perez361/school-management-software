// Terminal report cards: two A5 cards per A4 page, for one student, a class or
// a whole school. Used by the desktop (printing a class, works offline from
// saved data) and by the API's background jobs (bulk and published cards),
// so both print exactly the same card.
import type { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import { gradeOf } from '@sms/shared/gradebook'
import { headRemark, teacherRemark } from '@sms/reports/remarks'
import { newPdf } from '@sms/reports/pdf'
import { capitalise, formatAmount, printedOn } from '@sms/reports/text'
import { tidyName } from '@sms/shared/people'

/** Everything one card shows: the shape of GET /students/:id/report-card. */
export interface ReportCardData {
  school: { name: string; reportNextTermName: string | null; reportNextTermFeeMinor: number }
  term: { name: string; sequence?: number; academicYear: string }
  student: { id: string; studentNo: string; name: string; gender: string; className: string }
  /** CA out of 50, exam out of 100 (counts half), total out of 100. */
  results: { subject: string; ca: number; exam: number; total: number; grade: string | null; remark: string | null }[]
  /** Of the totals, as printed (one decimal); null with no results. */
  average: number | null
  position: number | null
  classSize: number
  /** The term's bills, and what is still owed from the terms before it. */
  billing: { totalMinor: number; paidMinor: number; owedMinor: number; overpaidMinor: number; earlierOwedMinor: number }
  attendance: { totalDays: number; present: number; absent: number; late: number; excused: number }
}

type RGB = [number, number, number]
const CRIMSON: RGB = [92, 15, 15]
const CRIMSON_MID: RGB = [139, 26, 26]
const GOLD: RGB = [201, 168, 76]
const GOLD_PALE: RGB = [253, 245, 240]
const TEXT: RGB = [44, 10, 10]
const GREEN: RGB = [22, 163, 74]

// ── A5 layout (each card = half of A4 = 210mm × 148.5mm) ──────────────────
// Chosen so the worst case (14 subjects + every optional row) still fits.
const MARGIN = 7
const HDR_H = 12
const GOLD_LN = 0.5
const INFO_Y = HDR_H + GOLD_LN + 2
const INFO_H = 15
const TBL_Y = INFO_Y + INFO_H + 2
const SUM_H = 7
const SUM_GAP = 1
const ROW_H = 6.5
const ROW_GAP = 1
const REM_H = 11
const SIG_H = 5

/** Draws the cards into `doc` (a new A4 portrait jsPDF), starting on its current page. */
export function drawReportCards(doc: jsPDF, cards: ReportCardData[], generated = new Date()): void {
  const pw = doc.internal.pageSize.getWidth()
  const ph = doc.internal.pageSize.getHeight()
  const cardH = ph / 2
  const footY = cardH - 3

  cards.forEach((data, idx) => {
    const isSecond = idx % 2 === 1
    const yOff = isSecond ? cardH : 0
    if (idx > 0 && !isSecond) doc.addPage()
    const schoolName = data.school.name
    const termName = data.term.name
    const year = data.term.academicYear

    // Dashed cut line between the two cards on the same page
    if (isSecond) {
      doc.setDrawColor(180, 150, 150); doc.setLineWidth(0.3)
      doc.setLineDashPattern([3, 2], 0)
      doc.line(4, cardH, pw - 4, cardH)
      doc.setLineDashPattern([], 0)
    }

    // ── Header band
    doc.setFillColor(...CRIMSON)
    doc.rect(0, yOff, pw, HDR_H, 'F')
    doc.setFillColor(...GOLD)
    doc.rect(0, yOff + HDR_H, pw, GOLD_LN, 'F')
    doc.setTextColor(...GOLD); doc.setFontSize(11); doc.setFont('helvetica', 'bold')
    doc.text(schoolName.toUpperCase(), pw / 2, yOff + 7, { align: 'center' })
    doc.setFontSize(7); doc.setFont('helvetica', 'normal'); doc.setTextColor(255, 255, 255)
    doc.text(`TERMINAL REPORT CARD  —  ${termName.toUpperCase()}  ·  ${year}`, pw / 2, yOff + 11.5, { align: 'center' })

    // ── Student info box
    const infoTop = yOff + INFO_Y
    doc.setFillColor(...GOLD_PALE)
    doc.rect(MARGIN, infoTop, pw - MARGIN * 2, INFO_H, 'F')
    doc.setDrawColor(...GOLD); doc.setLineWidth(0.2)
    doc.rect(MARGIN, infoTop, pw - MARGIN * 2, INFO_H, 'S')
    const infoLeft: [string, string][] = [
      ['Name:', tidyName(data.student.name)],
      ['ID:', data.student.studentNo],
      ['Class:', data.student.className],
    ]
    const infoRight: [string, string][] = [
      ['Gender:', capitalise(data.student.gender)],
      ['Position:', data.position ? `${data.position} / ${data.classSize}` : 'N/A'],
      ['Year:', year],
    ]
    doc.setFontSize(7)
    infoLeft.forEach(([k, v], i) => {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID); doc.text(k, MARGIN + 3, infoTop + 4 + i * 4.2)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT); doc.text(String(v), MARGIN + 20, infoTop + 4 + i * 4.2)
    })
    infoRight.forEach(([k, v], i) => {
      doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID); doc.text(k, 108, infoTop + 4 + i * 4.2)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT); doc.text(String(v), 124, infoTop + 4 + i * 4.2)
    })

    // ── Results table (the grade and remark the school recorded)
    const tblStart = yOff + TBL_Y
    if (data.results.length > 0) {
      autoTable(doc, {
        startY: tblStart,
        head: [['Subject', 'CA /50', 'Exam /50', 'Total /100', 'Grd', 'Remark']],
        body: data.results.map((r) => [
          r.subject, Number(r.ca).toFixed(1), (Number(r.exam) / 2).toFixed(1), Number(r.total).toFixed(1),
          r.grade ?? gradeOf(r.total).grade, r.remark ?? gradeOf(r.total).remark,
        ]),
        theme: 'grid',
        headStyles: { fillColor: CRIMSON, textColor: GOLD, fontSize: 7, fontStyle: 'bold', cellPadding: 1.2 },
        bodyStyles: { fontSize: 7, textColor: TEXT, cellPadding: 1.2 },
        alternateRowStyles: { fillColor: GOLD_PALE },
        columnStyles: {
          0: { cellWidth: 52 },
          1: { cellWidth: 18, halign: 'center' },
          2: { cellWidth: 18, halign: 'center' },
          3: { cellWidth: 22, halign: 'center' },
          4: { cellWidth: 10, halign: 'center' },
          5: { cellWidth: 'auto' },
        },
        margin: { left: MARGIN, right: MARGIN },
        tableWidth: pw - MARGIN * 2,
      })
    }

    const tableEndY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? tblStart + 20
    const avg = data.average ?? 0

    // ── Summary strip
    let cy = tableEndY + SUM_GAP
    doc.setFillColor(...CRIMSON)
    doc.rect(MARGIN, cy, pw - MARGIN * 2, SUM_H, 'F')
    doc.setTextColor(...GOLD); doc.setFontSize(7); doc.setFont('helvetica', 'bold')
    doc.text(`Avg: ${avg.toFixed(1)}%`, MARGIN + 3, cy + 4.8)
    doc.text(`Grade: ${data.average === null ? '—' : gradeOf(avg).grade}`, 65, cy + 4.8)
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'normal')
    doc.text(`Subjects: ${data.results.length}`, 120, cy + 4.8)
    cy += SUM_H + ROW_GAP

    // ── Attendance
    const att = data.attendance
    if (att && att.totalDays > 0) {
      doc.setFillColor(240, 255, 244)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'F')
      doc.setDrawColor(...GREEN); doc.setLineWidth(0.2)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'S')
      doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(...GREEN)
      doc.text('Attendance:', MARGIN + 3, cy + 4.4)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT)
      const pct = Math.round((att.present / att.totalDays) * 100)
      doc.text(`Days: ${att.totalDays}  Present: ${att.present}  Absent: ${att.absent}  Late: ${att.late}  Rate: ${pct}%`, 38, cy + 4.4)
      cy += ROW_H + ROW_GAP
    }

    // ── Billing (one row, so the card still fits when there is an older debt too)
    const b = data.billing
    if (b.totalMinor > 0 || b.earlierOwedMinor > 0) {
      doc.setFillColor(255, 248, 230)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'F')
      doc.setDrawColor(...GOLD); doc.setLineWidth(0.2)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'S')
      doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID)
      doc.text('Term Bill:', MARGIN + 3, cy + 4.4)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT)
      const paidOver = b.overpaidMinor > 0 ? ` (${formatAmount(b.overpaidMinor)} over)` : ''
      doc.text(`Billed: GHS ${formatAmount(b.totalMinor)}  Paid: GHS ${formatAmount(b.paidMinor)}${paidOver}`, 26, cy + 4.4)
      doc.setFont('helvetica', 'bold')
      const owes = (minor: number) => doc.setTextColor(...(minor > 0 ? [185, 28, 28] as RGB : GREEN))
      owes(b.owedMinor)
      doc.text(`Owed: GHS ${formatAmount(b.owedMinor)}`, 108, cy + 4.4)
      if (b.earlierOwedMinor > 0) {
        owes(b.earlierOwedMinor)
        doc.text(`Owed from earlier terms: GHS ${formatAmount(b.earlierOwedMinor)}`, pw - MARGIN - 3, cy + 4.4, { align: 'right' })
      }
      cy += ROW_H + ROW_GAP
    }

    // ── Next term fees
    const nextFee = Number(data.school.reportNextTermFeeMinor ?? 0)
    if (nextFee > 0) {
      doc.setFillColor(240, 248, 255)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'F')
      doc.setDrawColor(100, 140, 200); doc.setLineWidth(0.2)
      doc.rect(MARGIN, cy, pw - MARGIN * 2, ROW_H, 'S')
      doc.setFontSize(7); doc.setFont('helvetica', 'bold'); doc.setTextColor(30, 60, 130)
      doc.text(`${data.school.reportNextTermName ?? 'Next Term'} Fees:`, MARGIN + 3, cy + 4.4)
      doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT)
      doc.text(`GHS ${formatAmount(nextFee)} — Please pay at the start of term.`, 48, cy + 4.4)
      cy += ROW_H + ROW_GAP
    }

    // ── Remarks boxes
    const remarkBoxW = (pw - MARGIN * 2 - 2) / 2
    const box2X = MARGIN + remarkBoxW + 2
    const finalTerm = data.term.sequence ? data.term.sequence === 3 : termName === 'Term 3'
    doc.setDrawColor(...GOLD); doc.setLineWidth(0.2)
    doc.rect(MARGIN, cy, remarkBoxW, REM_H, 'S')
    doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID)
    doc.text("Class Teacher's Remark:", MARGIN + 2, cy + 3.5)
    doc.setFont('helvetica', 'italic'); doc.setTextColor(...TEXT)
    doc.text(teacherRemark(avg, data.student.id), MARGIN + 2, cy + 7.5, { maxWidth: remarkBoxW - 4 })

    doc.setDrawColor(...GOLD); doc.setLineWidth(0.2)
    doc.rect(box2X, cy, remarkBoxW, REM_H, 'S')
    doc.setFontSize(6.5); doc.setFont('helvetica', 'bold'); doc.setTextColor(...CRIMSON_MID)
    doc.text("Headteacher's Remark:", box2X + 2, cy + 3.5)
    doc.setFont('helvetica', 'italic'); doc.setTextColor(...TEXT)
    doc.text(headRemark(avg, data.student.id, finalTerm), box2X + 2, cy + 7.5, { maxWidth: remarkBoxW - 4 })
    cy += REM_H + 1

    // ── Signature lines
    doc.setFontSize(6.5); doc.setFont('helvetica', 'normal'); doc.setTextColor(...TEXT)
    doc.text('Signature: ____________________', MARGIN + 2, cy + SIG_H - 1)
    doc.text('Signature: ____________________', box2X + 2, cy + SIG_H - 1)

    // ── Footer
    doc.setFontSize(6); doc.setTextColor(160, 100, 100); doc.setFont('helvetica', 'normal')
    doc.text(`Generated ${printedOn(generated)} — ${schoolName}`, pw / 2, yOff + footY, { align: 'center' })
  })
}

/** A PDF of the cards (A4, two per page) as bytes. */
export function reportCardsPdf(cards: ReportCardData[], generated = new Date()): Uint8Array {
  const doc = newPdf()
  drawReportCards(doc, cards, generated)
  return new Uint8Array(doc.output('arraybuffer'))
}
