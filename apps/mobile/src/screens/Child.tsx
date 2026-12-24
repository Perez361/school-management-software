// One child: at a glance, results (published terms) with report cards,
// attendance, and fees with paying online.
import * as WebBrowser from 'expo-web-browser'
import { useCallback, useEffect, useState } from 'react'
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { owedOn, paidOver } from '../../../../packages/shared/src/fees'
import { leftMark } from '../../../../packages/shared/src/people'
import { api, isOffline, type Attendance, type ChildOverview, type Fees, type TermResults } from '../api'
import { APP_SCHEME } from '../config'
import { cedis, day, firstName, ordinal } from '../format'
import { isSettled, onPaymentProgress, payerIsBack, rememberPayment, usePaymentProgress } from '../payments'
import { colors, serif } from '../theme'
import { Button, Card, Loading, Pill, Problem, Row, SavedNotice, SectionTitle, styles as ui } from '../ui'

export type ChildTab = 'overview' | 'results' | 'attendance' | 'fees'
const TABS: { key: ChildTab; label: string }[] = [
  { key: 'overview', label: 'Overview' }, { key: 'results', label: 'Results' },
  { key: 'attendance', label: 'Attendance' }, { key: 'fees', label: 'Fees' },
]

export default function Child({ id, name, tab, onTab }: { id: string; name: string; tab: ChildTab; onTab: (t: ChildTab) => void }) {
  return (
    <View style={{ flex: 1, backgroundColor: colors.cream }}>
      <View style={local.tabs}>
        {TABS.map((t) => (
          <Pressable key={t.key} onPress={() => onTab(t.key)} style={[local.tab, tab === t.key && local.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: tab === t.key }}>
            <Text style={[local.tabText, tab === t.key && local.tabTextOn]}>{t.label}</Text>
          </Pressable>
        ))}
      </View>
      {tab === 'overview' && <Overview id={id} name={name} onTab={onTab} />}
      {tab === 'results' && <Results id={id} />}
      {tab === 'attendance' && <AttendanceTab id={id} />}
      {tab === 'fees' && <FeesTab id={id} name={name} />}
    </View>
  )
}

/** Loads with the phone's saved copy as a fallback; pull down to refresh. */
function useLoad<T>(fetcher: () => Promise<{ data: T; saved: boolean }>) {
  const [data, setData] = useState<T | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const load = useCallback(async () => {
    setError('')
    try {
      const r = await fetcher()
      setData(r.data); setSaved(r.saved)
    } catch (e) {
      setError(isOffline(e) ? 'No connection, and nothing saved on this phone yet.' : e instanceof Error ? e.message : String(e))
    }
  }, [fetcher])
  useEffect(() => { void load() }, [load])
  const refresh = async () => { setRefreshing(true); await load(); setRefreshing(false) }
  const control = <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.crimson} />
  return { data, saved, error, load, control }
}

function Page({ control, saved, error, children }: { control: React.ReactElement<typeof RefreshControl>; saved: boolean; error: string; children: React.ReactNode }) {
  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} refreshControl={control}>
      {saved && <SavedNotice />}
      {error ? <Problem text={error} /> : null}
      {children}
    </ScrollView>
  )
}

// ── Overview ────────────────────────────────────────────────────────────────

function Overview({ id, name, onTab }: { id: string; name: string; onTab: (t: ChildTab) => void }) {
  const fetcher = useCallback(() => api.child(id), [id])
  const { data, saved, error, control } = useLoad<ChildOverview>(fetcher)
  if (!data && !error) return <Loading />
  const att = data?.attendance
  const left = leftMark(data?.status ?? 'active')
  const rate = att && att.totalDays > 0 ? Math.round((att.present / att.totalDays) * 100) : null
  return (
    <Page control={control} saved={saved} error={error}>
      {data && (
        <>
          <Card>
            <Text style={local.big}>{name}</Text>
            <Text style={ui.muted}>
              {left ? `${left} · ${data.leftOn ? `last day ${day(data.leftOn)}` : 'no longer at the school'}`
                : data.currentTerm ? `${data.currentTerm.name} · ${data.currentTerm.academicYear}` : 'No current term'}
            </Text>
            {left && <Text style={[ui.muted, { marginTop: 6 }]}>Their results and fees stay here. You won’t get school notices for them.</Text>}
          </Card>
          <Card>
            <SectionTitle>Fees</SectionTitle>
            {data.owedMinor > 0 ? (
              <>
                <Text style={[local.amount, { color: colors.red }]}>{cedis(data.owedMinor)} owed</Text>
                <View style={{ marginTop: 10 }}><Button title="See fees and pay" onPress={() => onTab('fees')} /></View>
              </>
            ) : <Text style={[local.amount, { color: colors.green }]}>Nothing owed</Text>}
            {data.creditMinor > 0 && <Text style={[ui.muted, { marginTop: 8 }]}>Credit with the school: {cedis(data.creditMinor)}</Text>}
          </Card>
          {(!left || (att && att.totalDays > 0)) && (
            <Card>
              <SectionTitle>Attendance this term</SectionTitle>
              {att && att.totalDays > 0 ? (
                <>
                  <Text style={local.amount}>{rate}% present</Text>
                  <Text style={ui.muted}>{att.present} of {att.totalDays} days · {att.absent} absent · {att.late} late</Text>
                </>
              ) : <Text style={ui.muted}>No attendance recorded yet this term.</Text>}
            </Card>
          )}
          <Card>
            <SectionTitle>Results</SectionTitle>
            {data.latestResults ? (
              <Pressable onPress={() => onTab('results')}>
                <Text style={local.amount}>{data.latestResults.average !== null ? `${data.latestResults.average.toFixed(1)}% average` : 'Results out'}</Text>
                <Text style={ui.muted}>
                  {data.latestResults.termName} · {data.latestResults.academicYear}
                  {data.latestResults.position ? ` · ${ordinal(data.latestResults.position)} of ${data.latestResults.classSize}` : ''}
                </Text>
              </Pressable>
            ) : <Text style={ui.muted}>The school hasn’t published results yet.</Text>}
          </Card>
        </>
      )}
    </Page>
  )
}

// ── Results ─────────────────────────────────────────────────────────────────

function Results({ id }: { id: string }) {
  const fetcher = useCallback(() => api.results(id), [id])
  const { data, saved, error, control } = useLoad<TermResults[]>(fetcher)
  const [opening, setOpening] = useState('')

  async function openCard(termId: string) {
    setOpening(termId)
    try {
      const { url } = await api.reportCardLink(id, termId)
      await WebBrowser.openBrowserAsync(url)
    } catch (e) {
      Alert.alert('Report card', e instanceof Error ? e.message : 'Could not open the report card.')
    } finally { setOpening('') }
  }

  if (!data && !error) return <Loading />
  return (
    <Page control={control} saved={saved} error={error}>
      {data?.length === 0 && <Card><Text style={ui.body}>The school hasn’t published any results yet. You’ll get a notification when they do.</Text></Card>}
      {data?.map((t) => (
        <Card key={t.termId}>
          <Text style={local.cardTitle}>{t.termName} · {t.academicYear}</Text>
          <Text style={ui.muted}>
            {t.className}{t.average !== null ? ` · average ${t.average.toFixed(1)}%` : ''}{t.position ? ` · ${ordinal(t.position)} of ${t.classSize}` : ''}
          </Text>
          <View style={local.tableHead}>
            <Text style={[local.th, { flex: 1 }]}>Subject</Text>
            <Text style={local.thNum}>CA</Text><Text style={local.thNum}>Exam</Text><Text style={local.thNum}>Total</Text><Text style={local.thGrade}>Grd</Text>
          </View>
          {t.results.map((r) => (
            <View key={r.subject} style={local.tr}>
              <Text style={[local.td, { flex: 1 }]} numberOfLines={2}>{r.subject}</Text>
              <Text style={local.tdNum}>{r.ca}</Text><Text style={local.tdNum}>{r.exam}</Text>
              <Text style={[local.tdNum, { fontWeight: '700' }]}>{r.total}</Text><Text style={local.tdGrade}>{r.grade ?? '—'}</Text>
            </View>
          ))}
          <Text style={[ui.muted, { marginTop: 6 }]}>CA out of 50 · exam out of 100, counted at half · total out of 100</Text>
          {t.hasReportCard && (
            <View style={{ marginTop: 12 }}>
              <Button tone="quiet" title={opening === t.termId ? 'Opening…' : 'Open report card (PDF)'} onPress={() => openCard(t.termId)} disabled={!!opening} />
            </View>
          )}
        </Card>
      ))}
    </Page>
  )
}

// ── Attendance ──────────────────────────────────────────────────────────────

const STATUS: Record<string, { label: string; color: string; bg: string }> = {
  present: { label: 'Present', color: colors.green, bg: colors.greenBg },
  absent: { label: 'Absent', color: colors.red, bg: colors.redBg },
  late: { label: 'Late', color: colors.amber, bg: colors.amberBg },
  excused: { label: 'Excused', color: colors.blue, bg: colors.blueBg },
}

function AttendanceTab({ id }: { id: string }) {
  const fetcher = useCallback(() => api.attendance(id), [id])
  const { data, saved, error, control } = useLoad<Attendance>(fetcher)
  if (!data && !error) return <Loading />
  const c = data?.counts
  return (
    <Page control={control} saved={saved} error={error}>
      {data && !data.term && <Card><Text style={ui.muted}>No current term.</Text></Card>}
      {c && (
        <Card>
          <SectionTitle>{data?.term?.name}</SectionTitle>
          <Row label="School days recorded" value={String(c.totalDays)} />
          <Row label="Present" value={String(c.present)} />
          <Row label="Absent" value={String(c.absent)} strong={c.absent > 0} />
          <Row label="Late" value={String(c.late)} />
          <Row label="Excused" value={String(c.excused)} />
        </Card>
      )}
      {data?.days.map((d) => (
        <View key={d.date} style={local.dayRow}>
          <Text style={ui.body}>{day(d.date)}</Text>
          <Pill text={STATUS[d.status]?.label ?? d.status} color={STATUS[d.status]?.color ?? colors.text} bg={STATUS[d.status]?.bg ?? colors.goldPale} />
        </View>
      ))}
    </Page>
  )
}

// ── Fees ────────────────────────────────────────────────────────────────────

function FeesTab({ id, name }: { id: string; name: string }) {
  const fetcher = useCallback(() => api.fees(id), [id])
  const { data, saved, error, control, load } = useLoad<Fees>(fetcher)
  const [paying, setPaying] = useState('')
  const progress = usePaymentProgress()
  const checkingInvoice = progress && !isSettled(progress.watch.state) ? progress.payment.invoiceId : null

  // When a payment for this child settles, show the new balance.
  useEffect(() => onPaymentProgress((p) => {
    if (p && p.payment.childId === id && isSettled(p.watch.state)) void load()
  }), [id, load])

  async function pay(invoiceId: string) {
    setPaying(invoiceId)
    try {
      const checkout = await api.startPayment(invoiceId)
      const ok = await new Promise<boolean>((resolve) => Alert.alert(
        'Pay school fees',
        `You pay ${cedis(checkout.chargedMinor)}: ${cedis(checkout.amountMinor)} for ${firstName(name)}'s fees plus ${cedis(checkout.feeMinor)} Paystack fee. Pay by mobile money or card on the next page.`,
        [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: 'Continue', onPress: () => resolve(true) }],
      ))
      if (!ok) return
      // Kept on the phone first: if the phone closes the app while Paystack's page is open, it carries on later.
      await rememberPayment({ reference: checkout.reference, invoiceId, childId: id, childName: name, chargedMinor: checkout.chargedMinor, startedAt: Date.now() })
      // Paystack's page; the API's return page hands back to the app when done.
      await WebBrowser.openAuthSessionAsync(checkout.authorizationUrl, `${APP_SCHEME}://payment`)
      // Back from Paystack: checked now and on the shared schedule; the banner and a message say how it went.
      payerIsBack()
    } catch (e) {
      Alert.alert('Payment', e instanceof Error ? e.message : 'Could not start the payment.')
    } finally {
      setPaying('')
    }
  }

  if (!data && !error) return <Loading />
  return (
    <Page control={control} saved={saved} error={error}>
      {data?.invoices.length === 0 && <Card><Text style={ui.muted}>No fees billed yet.</Text></Card>}
      {data && data.creditMinor > 0 && (
        <Card>
          <Text style={local.cardTitle}>Credit with the school: {cedis(data.creditMinor)}</Text>
          <Text style={[ui.muted, { marginBottom: 6 }]}>Money your bills didn’t need. The school is keeping it for you. Ask them to use it on another bill or to give it back.</Text>
          {data.credits.map((c, i) => (
            <Row key={i} value={cedis(c.amountMinor)}
              label={c.invoiceNo ? `Paid over on ${c.invoiceNo}` : [c.receiptNo ?? 'Payment', c.paidAt && day(c.paidAt)].filter(Boolean).join(' · ')} />
          ))}
        </Card>
      )}
      {!!data?.givenBack?.length && (
        <Card>
          <Text style={local.cardTitle}>Given back to you</Text>
          <Text style={[ui.muted, { marginBottom: 6 }]}>The school recorded giving you this money. If you did not receive it, contact them.</Text>
          {data.givenBack.map((g, i) => (
            <Row key={i} value={cedis(g.amountMinor)}
              label={[day(g.givenOn), g.method.replace('_', ' '), g.receiptNo && `from ${g.receiptNo}`].filter(Boolean).join(' · ')} />
          ))}
        </Card>
      )}
      {data?.invoices.map((inv) => (
        <Card key={inv.id}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline' }}>
            <Text style={local.cardTitle}>{inv.termName} · {inv.academicYear}</Text>
            <Text style={ui.muted}>{inv.invoiceNo}</Text>
          </View>
          {inv.lines.map((l, i) => <Row key={i} label={l.description} value={cedis(l.amountMinor)} />)}
          <View style={local.divider} />
          <Row label="Billed" value={cedis(inv.totalMinor)} />
          <Row label="Paid" value={cedis(inv.paidMinor)} />
          <Row label="Balance" value={cedis(owedOn(inv))} strong />
          {paidOver(inv) > 0 && <Row label="Paid over, kept as credit" value={cedis(paidOver(inv))} />}
          {inv.payments.length + (inv.credits?.length ?? 0) > 0 && (
            <View style={{ marginTop: 8 }}>
              {inv.payments.map((p, i) => (
                <Text key={i} style={ui.muted}>
                  {day(p.paidAt)} · {cedis(p.amountMinor)} · {p.online ? 'online' : p.method.replace('_', ' ')}{p.receiptNo ? ` · ${p.receiptNo}` : ''}
                  {p.usedOn?.map((u) => `\n   ${cedis(u.amountMinor)} of it used on ${u.invoiceNo}`)}
                  {p.givenBack?.map((g) => `\n   ${cedis(g.amountMinor)} of it given back on ${day(g.givenOn)}`)}
                </Text>
              ))}
              {inv.credits?.map((c, i) => (
                <Text key={`credit-${i}`} style={ui.muted}>{day(c.usedAt)} · {cedis(c.amountMinor)} · from credit{c.receiptNo ? ` · ${c.receiptNo}` : ''}</Text>
              ))}
            </View>
          )}
          {owedOn(inv) > 0 && (
            <View style={{ marginTop: 12 }}>
              {data.onlinePayments
                ? <Button
                    title={paying === inv.id ? 'Starting…' : checkingInvoice === inv.id ? 'Checking the payment…' : `Pay ${cedis(owedOn(inv))}`}
                    onPress={() => pay(inv.id)} disabled={!!paying || saved || checkingInvoice !== null} />
                : <Text style={ui.muted}>Pay at the school. Online payment isn’t set up for this school yet.</Text>}
            </View>
          )}
        </Card>
      ))}
      {data?.onlinePayments && (
        <Text style={[ui.muted, { textAlign: 'center' }]}>Online payments include Paystack’s {data.pricing.paystackPercent}% fee. You can also pay at the school.</Text>
      )}
    </Page>
  )
}

const local = StyleSheet.create({
  tabs: { flexDirection: 'row', backgroundColor: colors.surface, borderBottomWidth: 1, borderBottomColor: colors.border },
  tab: { flex: 1, paddingVertical: 13, alignItems: 'center', borderBottomWidth: 3, borderBottomColor: 'transparent' },
  tabOn: { borderBottomColor: colors.gold },
  tabText: { color: colors.textSoft, fontWeight: '600', fontSize: 13 },
  tabTextOn: { color: colors.crimson, fontWeight: '800' },
  big: { fontFamily: serif, fontSize: 22, fontWeight: '700', color: colors.text },
  amount: { fontSize: 20, fontWeight: '800', color: colors.text },
  cardTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 2 },
  tableHead: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: colors.border, paddingVertical: 6, marginTop: 10 },
  th: { fontSize: 12, fontWeight: '700', color: colors.textSoft },
  thNum: { width: 46, textAlign: 'right', fontSize: 12, fontWeight: '700', color: colors.textSoft },
  thGrade: { width: 36, textAlign: 'right', fontSize: 12, fontWeight: '700', color: colors.textSoft },
  tr: { flexDirection: 'row', paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  td: { fontSize: 14, color: colors.text },
  tdNum: { width: 46, textAlign: 'right', fontSize: 14, color: colors.text },
  tdGrade: { width: 36, textAlign: 'right', fontSize: 14, fontWeight: '800', color: colors.crimson },
  dayRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: colors.surface, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 6, borderWidth: 1, borderColor: colors.border },
  divider: { height: 1, backgroundColor: colors.border, marginVertical: 6 },
})
