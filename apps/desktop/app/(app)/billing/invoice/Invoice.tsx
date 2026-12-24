'use client'
// One invoice: what was charged, every payment and credit used on it, and the
// balance. A payment entered by mistake is reversed; money the school gave back
// is recorded on its payment (administrators); credit is taken off again. An
// unpaid invoice can be voided.
import { useState } from 'react'
import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, Globe, Plus } from 'lucide-react'
import { feeAccount, owedOn, paidOver } from '@sms/shared/fees'
import { CediReceipt } from '@/components/CediIcons'
import { PayWithCredit, TakeOffCredit } from '@/components/Credit'
import { GiveBack, WhereItWent } from '@/components/GiveBack'
import ReversePayment from '@/components/ReversePayment'
import { api, InvoiceDetail } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'
import { formatAmount, formatDate, METHOD_LABELS } from '@/lib/format'
import { useLoad } from '@/lib/use-load'
import { errorMessage } from '@/lib/utils'
import { OnlinePaymentPanel, paymentInProgress } from './OnlinePayment'

const small: React.CSSProperties = { padding: '4px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, cursor: 'pointer' }

export default function InvoicePage() {
  const searchParams = useSearchParams()
  const invoiceId = searchParams.get('id') ?? ''
  const { school } = useAuth()

  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  // A payment this computer was following for the invoice carries on where it was.
  const [payingOnline, setPayingOnline] = useState(() => paymentInProgress(invoiceId))

  const { loading, reload: load } = useLoad(async () => {
    if (!invoiceId) return
    setInvoice(await api.getInvoice(invoiceId).catch(() => api.getInvoiceTotals(invoiceId)).catch(() => null))
  }, [invoiceId], { live: true })

  async function voidInvoice() {
    if (!invoice) return
    const reason = prompt(`Why is invoice ${invoice.invoiceNo} being cancelled?`)
    if (!reason || reason.trim().length < 3) return
    setBusy('void'); setError('')
    try { await api.voidInvoice(invoice.id, reason.trim()); await load() }
    catch (e: unknown) { setError(errorMessage(e)) }
    finally { setBusy('') }
  }

  async function handleDownload() {
    if (!invoice) return
    const { newPdf } = await import('@sms/reports/pdf')
    const autoTable = (await import('jspdf-autotable')).default
    const doc = newPdf()
    const pw = doc.internal.pageSize.getWidth()

    doc.setFillColor(22, 163, 74)
    doc.rect(0, 0, pw, 28, 'F')
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(15)
    doc.setFont('helvetica', 'bold')
    doc.text(school?.name?.toUpperCase() ?? 'FEE INVOICE', pw / 2, 11, { align: 'center' })
    doc.setFontSize(9)
    doc.setFont('helvetica', 'normal')
    doc.text(`Invoice ${invoice.invoiceNo}`, pw / 2, 21, { align: 'center' })

    doc.setTextColor(0)
    let y = 38
    doc.setFontSize(10)
    const field = (label: string, value: string, x: number) => {
      doc.setFont('helvetica', 'bold'); doc.text(label, x, y)
      doc.setFont('helvetica', 'normal'); doc.text(value, x + 26, y)
    }
    field('Student:', `${invoice.studentName} (${invoice.studentNo})`, 14)
    field('Class:', invoice.className, 120)
    y += 7
    field('Term:', invoice.termName, 14)
    field('Issued:', formatDate(invoice.issuedAt), 120)

    autoTable(doc, {
      startY: y + 10,
      head: [['Fee', 'Amount (GHS)']],
      body: [
        ...invoice.lines.map(l => [l.description, formatAmount(l.amountMinor)]),
        [{ content: 'Total', styles: { fontStyle: 'bold' } }, { content: formatAmount(invoice.totalMinor), styles: { fontStyle: 'bold' } }],
      ],
      theme: 'grid',
      headStyles: { fillColor: [22, 163, 74], textColor: 255, fontSize: 9 },
      bodyStyles: { fontSize: 9 },
      margin: { left: 14, right: 14 },
    })

    // A payment still waiting for the server counts towards the total paid, so it is listed too.
    // Rows of their own, so the table adds up: credit used on this bill, and what went from a payment here to another bill or back to the parent.
    const paidRows = invoice.payments.filter(p => p.status === 'success' || (p.status === 'pending' && p.isProvisional))
    const creditRows = (invoice.credits ?? []).map(c => [c.receiptNo ?? '', formatDate(c.usedAt), 'From credit', formatAmount(c.amountMinor)])
    if (paidRows.length + creditRows.length > 0) {
      // @ts-expect-error lastAutoTable is added by jspdf-autotable
      const afterLines = doc.lastAutoTable.finalY as number
      autoTable(doc, {
        startY: afterLines + 8,
        head: [['Receipt', 'Date', 'Method', 'Paid (GHS)']],
        body: [
          ...paidRows.flatMap(p => [
            [p.status === 'pending' ? 'Provisional' : p.receiptNo ?? '', formatDate(p.paidAt), METHOD_LABELS[p.method] ?? p.method, formatAmount(p.amountMinor)],
            ...(p.usedOn ?? []).map(u => [p.receiptNo ?? '', '', `Credit used on ${u.invoiceNo}`, `- ${formatAmount(u.amountMinor)}`]),
            ...(p.givenBack ?? []).map(g => [p.receiptNo ?? '', formatDate(g.givenOn), `Given back (${(METHOD_LABELS[g.method] ?? g.method).toLowerCase()})`, `- ${formatAmount(g.amountMinor)}`]),
          ]),
          ...creditRows,
        ],
        theme: 'grid',
        headStyles: { fillColor: [22, 163, 74], textColor: 255, fontSize: 9 },
        bodyStyles: { fontSize: 9 },
        margin: { left: 14, right: 14 },
      })
    }

    // @ts-expect-error lastAutoTable is added by jspdf-autotable
    const end = (doc.lastAutoTable.finalY as number) + 10
    doc.setFont('helvetica', 'bold')
    doc.text(`Paid: GHS ${formatAmount(invoice.paidMinor)}     Balance: GHS ${formatAmount(owedOn(invoice))}${paidOver(invoice) > 0 ? `     Paid over: GHS ${formatAmount(paidOver(invoice))}` : ''}`, 14, end)

    doc.save(`${invoice.invoiceNo}.pdf`)
  }

  if (loading) {
    return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontFamily: 'var(--font-body)', color: 'var(--text-muted)' }}>Loading…</div>
  }

  if (!invoice) {
    return (
      <div style={{ minHeight: '100vh', background: 'var(--cream)', padding: 40 }}>
        <div style={{ fontFamily: 'var(--font-body)', color: 'var(--text-muted)' }}>Invoice not found.</div>
      </div>
    )
  }

  const voided = invoice.status === 'void'
  const credits = invoice.credits ?? []
  /** How much of a payment here is credit. */
  const creditFrom = new Map(feeAccount([invoice], invoice.payments).credits.map(({ payment, amountMinor }) => [payment?.id, amountMinor]))
  const canUseCredit = !voided && owedOn(invoice) > 0 && (invoice.pupilCreditMinor ?? 0) > 0

  return (
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <Link href="/billing" style={{ width: 34, height: 34, borderRadius: 9, background: 'var(--surface-2)', border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)', textDecoration: 'none', flexShrink: 0 }}>
            <ArrowLeft size={16} />
          </Link>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 4 }}>
              <div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} />
              <span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Billing</span>
            </div>
            <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(18px,4vw,24px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>
              Invoice {invoice.invoiceNo}{voided && <span style={{ marginLeft: 10, fontSize: 13, color: '#b91c1c' }}>Cancelled</span>}
            </h1>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {!voided && invoice.balanceMinor > 0 && (
            <Link href={`/billing/new?studentId=${invoice.studentId}&invoiceId=${invoice.id}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 18px', background: 'var(--surface)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, textDecoration: 'none', whiteSpace: 'nowrap' }}>
              <Plus size={15} /> Record payment
            </Link>
          )}
          {!voided && invoice.balanceMinor > 0 && !payingOnline && (
            <button type="button" onClick={() => setPayingOnline(true)} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 18px', background: 'var(--surface)', color: 'var(--navy)', border: '1px solid var(--border)', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }}>
              <Globe size={15} /> Take online payment
            </button>
          )}
          <button onClick={handleDownload} disabled={invoice.totalsOnly} title={invoice.totalsOnly ? 'Needs a connection' : undefined} style={{ opacity: invoice.totalsOnly ? 0.5 : 1, display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 20px', background: 'var(--navy)', color: 'var(--gold-pale)', border: 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer', boxShadow: '0 2px 10px rgba(139,26,26,0.2)', whiteSpace: 'nowrap' }}>
            <Download size={15} /> Download PDF
          </button>
        </div>
      </div>

      <div style={{ padding: 'clamp(12px,3vw,28px) clamp(16px,4vw,32px)', maxWidth: 720, display: 'flex', flexDirection: 'column', gap: 16 }}>
        {error && <div style={{ padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}

        {invoice.totalsOnly && (
          <div role="status" style={{ padding: '12px 16px', borderRadius: 10, background: '#eff6ff', border: '1px solid #bfdbfe', fontFamily: 'var(--font-body)', fontSize: 13, color: '#1e40af' }}>
            You are offline, and this bill was never opened on this computer. Only its totals are known here; what was billed and earlier payments show when the connection returns.
          </div>
        )}

        {payingOnline && (
          <OnlinePaymentPanel invoiceId={invoice.id} balanceMinor={invoice.balanceMinor} onPaid={() => void load()} onClose={() => setPayingOnline(false)} />
        )}

        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
          <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', display: 'flex', alignItems: 'center', gap: 10 }}>
            <CediReceipt size={16} color="#15803d" />
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Fee Invoice</span>
          </div>
          <div style={{ padding: 'clamp(16px,3vw,24px)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 16, marginBottom: 20 }}>
              {[
                ['Student', `${invoice.studentName} (${invoice.studentNo})`],
                ['Class', invoice.className],
                ['Term', invoice.termName],
                ['Issued', formatDate(invoice.issuedAt)],
              ].map(([label, value]) => (
                <div key={label}>
                  <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>{label}</div>
                  <div style={{ fontFamily: 'var(--font-body)', fontSize: 14, color: 'var(--navy)', fontWeight: 500 }}>{value}</div>
                </div>
              ))}
            </div>

            <div style={{ borderRadius: 10, border: '1px solid var(--border)', overflow: 'hidden', marginBottom: 16 }}>
              {invoice.lines.map((l, i) => (
                <div key={l.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 16px', borderBottom: i < invoice.lines.length - 1 ? '1px solid var(--border-soft)' : 'none', fontFamily: 'var(--font-body)', fontSize: 13 }}>
                  <span style={{ color: 'var(--navy)' }}>{l.description}</span>
                  <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 600 }}>GH₵ {formatAmount(l.amountMinor)}</span>
                </div>
              ))}
            </div>

            <div style={{ borderRadius: 10, overflow: 'hidden', border: '1px solid var(--border)' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', background: 'var(--navy)', padding: '10px 16px' }}>
                {['Total Billed (GH₵)', 'Paid (GH₵)', 'Balance (GH₵)'].map(h => (
                  <div key={h} style={{ fontFamily: 'var(--font-body)', fontSize: 10, fontWeight: 700, color: 'rgba(201,168,76,0.8)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>{h}</div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', padding: '14px 16px', background: 'var(--surface-2)' }}>
                <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: 'var(--navy)' }}>{formatAmount(invoice.totalMinor)}</div>
                <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: '#15803d' }}>{formatAmount(invoice.paidMinor)}</div>
                <div style={{ fontFamily: 'var(--font-heading)', fontSize: 20, fontWeight: 700, color: owedOn(invoice) > 0 ? '#b91c1c' : '#15803d' }}>{formatAmount(owedOn(invoice))}</div>
              </div>
            </div>
            {!voided && invoice.balanceMinor <= 0 && (
              <div style={{ marginTop: 16, padding: '10px 16px', borderRadius: 8, background: 'rgba(22,163,74,0.07)', border: '1px solid rgba(22,163,74,0.2)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: '#15803d', display: 'flex', alignItems: 'center', gap: 8 }}>
                <CheckCircle2 size={16} /> Fully paid: nothing is owed{paidOver(invoice) > 0 && `. GH₵ ${formatAmount(paidOver(invoice))} was paid over and is kept as credit.`}
              </div>
            )}
            {!voided && invoice.balanceMinor > 0 && (
              <div style={{ marginTop: 16, padding: '10px 16px', borderRadius: 8, background: 'rgba(185,28,28,0.07)', border: '1px solid rgba(185,28,28,0.2)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: '#b91c1c', display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={16} /> GH₵ {formatAmount(invoice.balanceMinor)} still owed
              </div>
            )}
          </div>
        </div>

        {canUseCredit && (
          <section aria-label="Credit" style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderLeft: '3px solid #b45309', borderRadius: 14, padding: '14px 22px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--navy)' }}>
              <Link href={`/students/detail?id=${invoice.studentId}`} className="action-link">{invoice.studentName}</Link> has <strong>GH₵ {formatAmount(invoice.pupilCreditMinor!)}</strong> of credit.
            </span>
            <PayWithCredit title="Use on this bill" creditMinor={invoice.pupilCreditMinor!} bills={[invoice]} onDone={load} />
          </section>
        )}

        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
          <div style={{ padding: '14px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)', fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>Payments</div>
          {invoice.payments.length + credits.length === 0
            ? <div style={{ padding: '24px 22px', fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>{invoice.totalsOnly && invoice.paidMinor > 0 ? 'Earlier payments show when the connection returns.' : 'No payments yet.'}</div>
            : invoice.payments.map((p, i) => (
              <div key={p.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 22px', borderBottom: i < invoice.payments.length + credits.length - 1 ? '1px solid var(--border-soft)' : 'none', fontFamily: 'var(--font-body)', fontSize: 13 }}>
                <div style={{ flex: 1, minWidth: 180 }}>
                  <div style={{ fontWeight: 600, color: 'var(--navy)' }}>
                    {p.receiptNo} · {p.paystackReference ? 'Online · ' : ''}{METHOD_LABELS[p.method] ?? p.method}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatDate(p.paidAt)}{p.notes ? ` · ${p.notes}` : ''}</div>
                  <WhereItWent payment={p} onDone={load} onError={setError} />
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: p.status === 'reversed' ? 'var(--text-muted)' : '#15803d', textDecoration: p.status === 'reversed' ? 'line-through' : 'none' }}>GH₵ {formatAmount(p.amountMinor)}</span>
                  {p.status === 'reversed'
                    ? <span style={{ fontSize: 11, fontWeight: 600, color: '#b91c1c' }}>{p.paystackReference ? 'Refunded' : 'Reversed'}</span>
                    : <ReversePayment payment={p} onDone={load} onError={setError} />}
                </div>
                <GiveBack payment={p} creditMinor={creditFrom.get(p.id) ?? 0} invoiceNo={invoice.invoiceNo} onDone={load} />
              </div>
            ))}
          {credits.map((c, i) => (
            <div key={c.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '12px 22px', borderBottom: i < credits.length - 1 ? '1px solid var(--border-soft)' : 'none', fontFamily: 'var(--font-body)', fontSize: 13 }}>
              <div>
                <div style={{ fontWeight: 600, color: 'var(--navy)' }}>From credit{c.receiptNo && ` · receipt ${c.receiptNo}`}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{formatDate(c.usedAt)}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontFamily: 'var(--font-heading)', fontWeight: 700, color: '#15803d' }}>GH₵ {formatAmount(c.amountMinor)}</span>
                <TakeOffCredit credit={c} onDone={load} onError={setError} />
              </div>
            </div>
          ))}
        </div>

        {!voided && invoice.paidMinor === 0 && (
          <div>
            <button type="button" onClick={voidInvoice} disabled={busy !== ''} style={{ ...small, color: '#b91c1c', padding: '8px 14px', fontSize: 12 }}>
              {busy === 'void' ? 'Cancelling…' : 'Cancel this invoice'}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
