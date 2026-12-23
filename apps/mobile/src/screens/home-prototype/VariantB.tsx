// PROTOTYPE, variant B: "What's new". One timeline for the whole family:
// absences, results, bills, payments and school notices, newest first, with
// chips to show one child. Fees still to pay are pinned on top. Every item
// opens the tab it came from.
import { useState } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { cedis, day, firstName, ordinal } from '../../format'
import { colors, serif } from '../../theme'
import { Button, Card, Loading, Pill, Problem, SavedNotice, styles as ui } from '../../ui'
import type { ChildTab } from '../Child'
import { dayHeading, useChildDetails, type HomeActions, type HomeData } from './data'

type Tone = 'red' | 'amber' | 'green' | 'blue' | 'plain'
interface Item {
  id: string
  at: string
  childId: string | null
  school: string
  tag: string
  tone: Tone
  title: string
  note: string
  tab: ChildTab | 'notices'
}

const TONE: Record<Tone, { color: string; bg: string }> = {
  red: { color: colors.red, bg: colors.redBg },
  amber: { color: colors.amber, bg: colors.amberBg },
  green: { color: colors.green, bg: colors.greenBg },
  blue: { color: colors.blue, bg: colors.blueBg },
  plain: { color: colors.text, bg: colors.goldPale },
}
const NOTICE: Record<string, { tag: string; tone: Tone }> = {
  general: { tag: 'Notice', tone: 'plain' }, pta: { tag: 'PTA', tone: 'blue' }, event: { tag: 'Event', tone: 'green' }, emergency: { tag: 'Emergency', tone: 'red' },
}

export default function VariantB({ data, actions }: { data: HomeData; actions: HomeActions }) {
  const { me, notices, overviews, saved, error, refreshing, refresh } = data
  const [only, setOnly] = useState<string | null>(null)
  const details = useChildDetails(me?.children.map((c) => c.id) ?? [])
  if (!me && !error) return <Loading />

  const children = me?.children ?? []
  const items: Item[] = []
  for (const c of children) {
    const first = firstName(c.name)
    const d = details[c.id]
    if (!d) continue
    for (const a of d.attendance?.days ?? []) {
      if (a.status !== 'absent' && a.status !== 'late') continue
      items.push({ id: `att-${c.id}-${a.date}`, at: a.date, childId: c.id, school: c.schoolName, tag: a.status === 'absent' ? 'Absent' : 'Late', tone: a.status === 'absent' ? 'red' : 'amber', title: `${first} was ${a.status}`, note: day(a.date), tab: 'attendance' })
    }
    for (const t of d.results) {
      items.push({ id: `res-${c.id}-${t.termId}`, at: t.publishedAt, childId: c.id, school: c.schoolName, tag: 'Results', tone: 'blue', title: `${t.termName} results for ${first}`, note: `${t.average !== null ? `Average ${t.average.toFixed(1)}%` : 'Results out'}${t.position ? ` · ${ordinal(t.position)} of ${t.classSize}` : ''}`, tab: 'results' })
    }
    for (const inv of d.fees?.invoices ?? []) {
      if (inv.issuedAt) items.push({ id: `bill-${inv.id}`, at: inv.issuedAt, childId: c.id, school: c.schoolName, tag: 'Bill', tone: 'plain', title: `New bill for ${first}: ${cedis(inv.totalMinor)}`, note: `${inv.termName} · ${inv.balanceMinor > 0 ? `${cedis(inv.balanceMinor)} to pay` : 'paid in full'}`, tab: 'fees' })
      inv.payments.forEach((p, i) => items.push({ id: `pay-${inv.id}-${i}`, at: p.paidAt, childId: c.id, school: c.schoolName, tag: 'Paid', tone: 'green', title: `Payment received for ${first}`, note: `${cedis(p.amountMinor)} · ${p.online ? 'paid online' : p.method.replace('_', ' ')}${p.receiptNo ? ` · ${p.receiptNo}` : ''}`, tab: 'fees' }))
    }
  }
  for (const n of notices) {
    items.push({ id: `notice-${n.id}`, at: n.createdAt, childId: null, school: n.schoolName, tag: NOTICE[n.kind].tag, tone: NOTICE[n.kind].tone, title: n.title, note: `${n.schoolName}${n.className ? ` · parents of ${n.className}` : ''}`, tab: 'notices' })
  }
  const chosen = children.find((c) => c.id === only)
  const shown = items
    .filter((i) => !chosen || i.childId === chosen.id || (i.childId === null && i.school === chosen.schoolName))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 40)
  const groups: { day: string; items: Item[] }[] = []
  for (const i of shown) {
    const heading = dayHeading(i.at)
    const last = groups[groups.length - 1]
    if (last?.day === heading) last.items.push(i)
    else groups.push({ day: heading, items: [i] })
  }
  const owing = children.filter((c) => (!chosen || c.id === chosen.id) && (overviews[c.id]?.owedMinor ?? 0) > 0)
  const open = (i: Item) => {
    if (i.tab === 'notices') { actions.onOpenNotices(); return }
    const c = children.find((x) => x.id === i.childId)
    if (c) actions.onOpenTab(c.id, c.name, i.tab)
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ paddingBottom: 96 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.crimson} />}>
      <View style={{ paddingHorizontal: 16, paddingTop: 18 }}>
        <View style={s.top}>
          <Text style={s.hello}>What’s new</Text>
          <Pressable onPress={actions.onSignOut} accessibilityRole="button"><Text style={s.signOut}>Sign out</Text></Pressable>
        </View>
        {saved && <SavedNotice />}
        {error ? <Problem text={error} /> : null}
      </View>

      {children.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.chips}>
          {[{ id: null as string | null, label: 'Everyone' }, ...children.map((c) => ({ id: c.id as string | null, label: firstName(c.name) }))].map((chip) => {
            const on = chip.id === only
            return (
              <Pressable key={chip.label} onPress={() => setOnly(chip.id)} style={[s.chip, on && s.chipOn]} accessibilityRole="button" accessibilityState={{ selected: on }}>
                <Text style={[s.chipText, on && s.chipTextOn]}>{chip.label}</Text>
              </Pressable>
            )
          })}
        </ScrollView>
      )}

      <View style={{ paddingHorizontal: 16 }}>
        {owing.map((c) => (
          <Card key={c.id} style={s.due}>
            <View style={{ flex: 1 }}>
              <Text style={s.dueLabel}>TO PAY</Text>
              <Text style={s.dueText}>{firstName(c.name)}: {cedis(overviews[c.id].owedMinor)}</Text>
            </View>
            <Button title="Pay" onPress={() => actions.onOpenTab(c.id, c.name, 'fees')} />
          </Card>
        ))}

        {groups.length === 0 && Object.keys(details).length === 0 && children.length > 0 && <Text style={[ui.muted, { textAlign: 'center', marginTop: 20 }]}>Gathering the latest…</Text>}
        {groups.length === 0 && Object.keys(details).length > 0 && <Card><Text style={ui.muted}>Nothing new yet this term.</Text></Card>}
        {groups.map((g) => (
          <View key={g.day} style={{ marginTop: 10 }}>
            <Text style={s.dayHeading}>{g.day}</Text>
            {g.items.map((i) => (
              <Pressable key={i.id} onPress={() => open(i)} accessibilityRole="button" style={({ pressed }) => [s.item, pressed && { opacity: 0.85 }]}>
                <View style={[s.stripe, { backgroundColor: TONE[i.tone].color }]} />
                <View style={{ flex: 1, gap: 4 }}>
                  <Pill text={i.tag} color={TONE[i.tone].color} bg={TONE[i.tone].bg} />
                  <Text style={s.itemTitle}>{i.title}</Text>
                  <Text style={ui.muted}>{i.note}</Text>
                </View>
              </Pressable>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  )
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 },
  hello: { fontFamily: serif, fontSize: 24, fontWeight: '700', color: colors.text },
  signOut: { color: colors.crimsonMid, fontWeight: '700', fontSize: 14 },
  chips: { paddingHorizontal: 16, paddingBottom: 12, gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface },
  chipOn: { backgroundColor: colors.crimson, borderColor: colors.crimson },
  chipText: { fontSize: 14, fontWeight: '600', color: colors.textSoft },
  chipTextOn: { color: '#fff' },
  due: { flexDirection: 'row', alignItems: 'center', gap: 12, borderColor: '#F3C9C9' },
  dueLabel: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: colors.red },
  dueText: { fontSize: 17, fontWeight: '800', color: colors.text, marginTop: 2 },
  dayHeading: { fontSize: 12, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.textMuted, marginBottom: 6 },
  item: { flexDirection: 'row', gap: 12, backgroundColor: colors.surface, borderRadius: 12, borderWidth: 1, borderColor: colors.border, padding: 12, marginBottom: 8, overflow: 'hidden' },
  stripe: { width: 3, borderRadius: 2, marginVertical: -2 },
  itemTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
})
