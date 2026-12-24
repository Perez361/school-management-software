// Fee statements: one page per student invoice for a term (what was billed,
// paid and is still owed). Used by the desktop for a class and by the API's
// background jobs for the whole school.
import type { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import { owedOn, paidOver } from '@sms/shared/fees'
import { newPdf } from '@sms/reports/pdf'
import { formatAmount } from '@sms/reports/text'
import { tidyName } from '@sms/shared/people'

export interface FeeStatementData {
  invoiceNo: string
  studentName: string
  studentNo: string
  className: string
  termName: string
  academicYear: string
  lines: { description: string; amountMinor: number }[]
  totalMinor: number
  paidMinor: number
  /** The part of `paidMinor` that is credit the school used on this bill. */
  creditUsedMinor?: number
}

export function drawFeeStatements(doc: jsPDF, schoolName: string, statements: FeeStatementData[]): void {
  const pw = doc.internal.pageSize.getWidth()
  statements.forEach((inv, i) => {
    if (i > 0) doc.addPage()
    doc.setFillColor(22, 163, 74); doc.rect(0, 0, pw, 28, 'F')
    doc.setTextColor(255, 255, 255); doc.setFontSize(15); doc.setFont('helvetica', 'bold')
    doc.text(schoolName.toUpperCase(), pw / 2, 11, { align: 'center' })
    doc.setFontSize(9); doc.setFont('helvetica', 'normal')
    doc.text('FEE INVOICE', pw / 2, 21, { align: 'center' })
    doc.setTextColor(0)
    let y = 38
    doc.setFontSize(10)
    doc.setFont('helvetica', 'bold'); doc.text('Student:', 14, y)
    doc.setFont('helvetica', 'normal'); doc.text(`${tidyName(inv.studentName)} (${inv.studentNo})`, 45, y)
    doc.setFont('helvetica', 'bold'); doc.text('Class:', 110, y)
    doc.setFont('helvetica', 'normal'); doc.text(inv.className, 130, y)
    y += 7
    doc.setFont('helvetica', 'bold'); doc.text('Term:', 14, y)
    doc.setFont('helvetica', 'normal'); doc.text(`${inv.termName} / ${inv.academicYear}   Invoice ${inv.invoiceNo}`, 45, y)
    autoTable(doc, {
      startY: y + 10,
      head: [['Fee Item', 'Amount (GHS)']],
      body: inv.lines.map((l) => [l.description, formatAmount(l.amountMinor)]),
      theme: 'grid',
      headStyles: { fillColor: [22, 163, 74], textColor: 255, fontSize: 9 },
      bodyStyles: { fontSize: 9 },
      alternateRowStyles: { fillColor: [240, 255, 244] },
      margin: { left: 14, right: 14 },
    })
    const fy = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 40
    const owes = owedOn(inv) > 0
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(0)
    doc.text(`Total Billed: GHS ${formatAmount(inv.totalMinor)}`, 14, fy + 8)
    doc.setTextColor(22, 163, 74); doc.text(`Total Paid: GHS ${formatAmount(inv.paidMinor)}`, 80, fy + 8)
    doc.setTextColor(owes ? 185 : 22, owes ? 28 : 163, owes ? 28 : 74)
    doc.text(`Outstanding: GHS ${formatAmount(owedOn(inv))}`, 148, fy + 8)
    const notes = [
      ...(inv.creditUsedMinor ? [`GHS ${formatAmount(inv.creditUsedMinor)} of what was paid is credit the school used on this bill.`] : []),
      ...(paidOver(inv) > 0 ? [`GHS ${formatAmount(paidOver(inv))} was paid over this bill. The school is keeping it as credit.`] : []),
    ]
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(22, 163, 74)
    notes.forEach((note, n) => doc.text(note, 14, fy + 15 + n * 5))
  })
}

export function feeStatementsPdf(schoolName: string, statements: FeeStatementData[]): Uint8Array {
  const doc = newPdf()
  drawFeeStatements(doc, schoolName, statements)
  return new Uint8Array(doc.output('arraybuffer'))
}
