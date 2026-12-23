// PROTOTYPE, variant A: "Child cards". Each child is a card that answers the
// three questions parents open the app for (do we owe fees, is my child
// attending, how are results) without a tap. Each answer opens its tab; a
// child who owes gets a Pay button on the card.
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Child, ChildOverview } from '../../api'
import { cedis, day, firstName, ordinal } from '../../format'
import { colors, serif } from '../../theme'
import { Button, Card, Chevron, Loading, Pill, Problem, SavedNotice, SectionTitle, styles as ui } from '../../ui'
import type { ChildTab } from '../Child'
import { attendanceRate, initial, type HomeActions, type HomeData } from './data'

const KIND = {
  general: { label: 'Notice', color: colors.text, bg: colors.goldPale },
  pta: { label: 'PTA', color: colors.blue, bg: colors.blueBg },
  event: { label: 'Event', color: colors.green, bg: colors.greenBg },
  emergency: { label: 'Emergency', color: colors.red, bg: colors.redBg },
}

export default function VariantA({ data, actions }: { data: HomeData; actions: HomeActions }) {
  const { me, notices, overviews, saved, error, refreshing, refresh } = data
  if (!me && !error) return <Loading />
  const owing = me?.children.filter((c) => (overviews[c.id]?.owedMinor ?? 0) > 0) ?? []
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ padding: 16, paddingBottom: 96 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.crimson} />}>
      <View style={s.top}>
        <View style={{ flex: 1 }}>
          <Text style={s.hello}>Hello{me ? `, ${firstName(me.parent.name)}` : ''}</Text>
          <Text style={ui.muted}>
            {!me ? '' : owing.length === 0 ? 'All fees are paid up.' : `${owing.map((c) => firstName(c.name)).join(' and ')} ${owing.length === 1 ? 'has' : 'have'} fees to pay.`}
          </Text>
        </View>
        <Pressable onPress={actions.onSignOut} accessibilityRole="button"><Text style={s.signOut}>Sign out</Text></Pressable>
      </View>
      {saved && <SavedNotice />}
      {error ? <Problem text={error} /> : null}

      {me?.children.length === 0 && (
        <Card><Text style={ui.body}>No children are linked to your number yet. Ask the school to check the phone number they have for you.</Text></Card>
      )}
      {me?.children.map((c) => (
        <ChildCard key={c.id} child={c} overview={overviews[c.id]}
          onOpen={() => actions.onOpenChild(c.id, c.name)}
          onTab={(tab) => actions.onOpenTab(c.id, c.name, tab)} />
      ))}

      <View style={s.noticesHead}>
        <SectionTitle>From the school</SectionTitle>
        {notices.length > 3 && <Pressable onPress={actions.onOpenNotices}><Text style={s.link}>See all</Text></Pressable>}
      </View>
      {notices.length === 0
        ? <Card><Text style={ui.muted}>No notices from the school yet.</Text></Card>
        : (
          <Card style={{ paddingVertical: 4 }}>
            {notices.slice(0, 3).map((n, i) => (
              <Pressable key={n.id} onPress={actions.onOpenNotices} style={[s.notice, i > 0 && s.noticeLine]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Pill text={KIND[n.kind].label} color={KIND[n.kind].color} bg={KIND[n.kind].bg} />
                  <Text style={ui.muted}>{day(n.createdAt)}</Text>
                </View>
                <Text style={s.noticeTitle} numberOfLines={2}>{n.title}</Text>
              </Pressable>
            ))}
          </Card>
        )}
    </ScrollView>
  )
}

function ChildCard({ child, overview, onOpen, onTab }: {
  child: Child
  overview: ChildOverview | undefined
  onOpen: () => void
  onTab: (tab: ChildTab) => void
}) {
  const owed = overview?.owedMinor ?? 0
  const rate = attendanceRate(overview?.attendance)
  const latest = overview?.latestResults
  const waiting = !overview
  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <Pressable onPress={onOpen} accessibilityRole="button" style={({ pressed }) => [s.head, pressed && { opacity: 0.8 }]}>
        <View style={s.avatar}><Text style={s.avatarText}>{initial(child.name)}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={s.name}>{child.name}</Text>
          <Text style={ui.muted}>{child.className} · {child.schoolName}</Text>
        </View>
        <Chevron />
      </Pressable>
      <View style={s.vitals}>
        <Vital label="Fees" onPress={() => onTab('fees')}
          value={waiting ? '…' : owed > 0 ? cedis(owed) : 'Paid up'}
          note={waiting ? '' : owed > 0 ? 'to pay' : 'nothing owed'}
          color={waiting ? colors.textMuted : owed > 0 ? colors.red : colors.green} />
        <Vital label="Attendance" onPress={() => onTab('attendance')}
          value={waiting ? '…' : rate === null ? '—' : `${rate}%`}
          note={waiting ? '' : overview?.attendance && overview.attendance.totalDays > 0 ? `${overview.attendance.absent} absent this term` : 'not recorded yet'}
          color={rate !== null && rate < 80 ? colors.amber : colors.text} />
        <Vital label="Results" onPress={() => onTab('results')}
          value={waiting ? '…' : latest?.average != null ? `${Math.round(latest.average)}%` : '—'}
          note={waiting ? '' : latest ? (latest.position ? `${ordinal(latest.position)} of ${latest.classSize}` : latest.termName) : 'not out yet'}
          color={colors.text} last />
      </View>
      {owed > 0 && (
        <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
          <Button title={`Pay ${cedis(owed)}`} onPress={() => onTab('fees')} />
        </View>
      )}
    </Card>
  )
}

function Vital({ label, value, note, color, onPress, last }: { label: string; value: string; note: string; color: string; onPress: () => void; last?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value} ${note}`}
      style={({ pressed }) => [s.vital, !last && s.vitalLine, pressed && { backgroundColor: colors.goldPale }]}>
      <Text style={s.vitalLabel}>{label}</Text>
      <Text style={[s.vitalValue, { color }]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={s.vitalNote} numberOfLines={1}>{note}</Text>
    </Pressable>
  )
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  hello: { fontFamily: serif, fontSize: 24, fontWeight: '700', color: colors.text },
  signOut: { color: colors.crimsonMid, fontWeight: '700', fontSize: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  avatar: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.goldPale, borderWidth: 1, borderColor: colors.gold, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: serif, fontSize: 19, fontWeight: '700', color: colors.crimson },
  name: { fontSize: 17, fontWeight: '700', color: colors.text },
  vitals: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.border },
  vital: { flex: 1, paddingVertical: 12, paddingHorizontal: 10 },
  vitalLine: { borderRightWidth: 1, borderRightColor: colors.border },
  vitalLabel: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase', color: colors.textMuted },
  vitalValue: { fontSize: 18, fontWeight: '800', marginTop: 4 },
  vitalNote: { fontSize: 12, color: colors.textSoft, marginTop: 1 },
  noticesHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 12 },
  link: { color: colors.crimsonMid, fontWeight: '700' },
  notice: { paddingVertical: 10 },
  noticeLine: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  noticeTitle: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 5 },
})
