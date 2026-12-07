// Fee statements: one page per student invoice for a term (what was billed,
// paid and is still owed). Used by the desktop for a class and by the API's
// background jobs for the whole school.
import { jsPDF } from 'jspdf'
import { autoTable } from 'jspdf-autotable'
import { formatAmount, toTitleCase } from '@sms/reports/text'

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
  balanceMinor: number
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
    doc.setFont('helvetica', 'normal'); doc.text(`${toTitleCase(inv.studentName)} (${inv.studentNo})`, 45, y)
    doc.setFont('helvetica', 'bold'); doc.text('Class:', 110, y)
    doc.setFont('helvetica', 'normal'); doc.text(inv.className, 130, y)
    y += 7
    doc.setFont('helvetica', 'bold'); doc.text('Term:', 14, y)
    doc.setFont('helvetica', 'normal'); doc.text(`${inv.termName} / ${inv.academicYear}   Invoice ${inv.invoiceNo}`, 45, y)
    autoTable(doc, {
      startY: y + 10,
      head: [['Fee Item', 'Amount (GHS)']],
      body: inv.lines.map((l) => [l.description, formatAmount(Number(l.amountMinor))]),
      theme: 'grid',
      headStyles: { fillColor: [22, 163, 74], textColor: 255, fontSize: 9 },
      bodyStyles: { fontSize: 9 },
      alternateRowStyles: { fillColor: [240, 255, 244] },
      margin: { left: 14, right: 14 },
    })
    const fy = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 40
    const owes = Number(inv.balanceMinor) > 0
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(0)
    doc.text(`Total Billed: GHS ${formatAmount(Number(inv.totalMinor))}`, 14, fy + 8)
    doc.setTextColor(22, 163, 74); doc.text(`Total Paid: GHS ${formatAmount(Number(inv.paidMinor))}`, 80, fy + 8)
    doc.setTextColor(owes ? 185 : 22, owes ? 28 : 163, owes ? 28 : 74)
    doc.text(`Outstanding: GHS ${formatAmount(Number(inv.balanceMinor))}`, 148, fy + 8)
  })
}

export function feeStatementsPdf(schoolName: string, statements: FeeStatementData[]): Uint8Array {
  const doc = new jsPDF()
  drawFeeStatements(doc, schoolName, statements)
  return new Uint8Array(doc.output('arraybuffer'))
}
