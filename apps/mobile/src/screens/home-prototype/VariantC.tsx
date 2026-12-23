// PROTOTYPE, variant C: "One child at a time". The children sit in a row at
// the top; picking one shows that child's whole picture on the home screen
// (fees with Pay, attendance with the last ten school days, latest results)
// with no extra tap. Notices below come from that child's school.
import { useState } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import type { Attendance } from '../../api'
import { cedis, day, firstName, ordinal } from '../../format'
import { colors, serif } from '../../theme'
import { Button, Card, Loading, Problem, SavedNotice, styles as ui } from '../../ui'
import { attendanceRate, initial, useChildDetails, type HomeActions, type HomeData } from './data'

const DAY: Record<string, { color: string; label: string }> = {
  present: { color: colors.green, label: 'Present' },
  late: { color: colors.amber, label: 'Late' },
  absent: { color: colors.red, label: 'Absent' },
  excused: { color: colors.blue, label: 'Excused' },
}

export default function VariantC({ data, actions }: { data: HomeData; actions: HomeActions }) {
  const { me, notices, overviews, saved, error, refreshing, refresh } = data
  const [picked, setPicked] = useState<string | null>(null)
  const children = me?.children ?? []
  const child = children.find((c) => c.id === picked) ?? children[0]
  const details = useChildDetails(child ? [child.id] : [])
  if (!me && !error) return <Loading />

  const overview = child ? overviews[child.id] : undefined
  const detail = child ? details[child.id] : undefined
  const owed = overview?.owedMinor ?? 0
  const att = overview?.attendance
  const rate = attendanceRate(att)
  const latest = detail?.results[0]
  const lastPayment = (detail?.fees?.invoices ?? []).flatMap((i) => i.payments).sort((a, b) => b.paidAt.localeCompare(a.paidAt))[0]
  const schoolNotices = notices.filter((n) => !child || n.schoolName === child.schoolName).slice(0, 3)
  const tab = (t: 'fees' | 'attendance' | 'results') => child && actions.onOpenTab(child.id, child.name, t)

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ paddingBottom: 96 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.crimson} />}>
      <View style={s.top}>
        <Text style={ui.muted}>Hello{me ? `, ${firstName(me.parent.name)}` : ''}</Text>
        <Pressable onPress={actions.onSignOut} accessibilityRole="button"><Text style={s.signOut}>Sign out</Text></Pressable>
      </View>

      {/* The children, side by side */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.kids}>
        {children.map((c) => {
          const on = c.id === child?.id
          const owes = (overviews[c.id]?.owedMinor ?? 0) > 0
          return (
            <Pressable key={c.id} onPress={() => setPicked(c.id)} accessibilityRole="tab" accessibilityState={{ selected: on }} style={s.kid}>
              <View style={[s.avatar, on && s.avatarOn]}>
                <Text style={[s.avatarText, on && { color: '#fff' }]}>{initial(c.name)}</Text>
                {owes && <View style={s.dot} />}
              </View>
              <Text style={[s.kidName, on && s.kidNameOn]} numberOfLines={1}>{firstName(c.name)}</Text>
            </Pressable>
          )
        })}
      </ScrollView>

      <View style={{ paddingHorizontal: 16 }}>
        {saved && <SavedNotice />}
        {error ? <Problem text={error} /> : null}
        {me && children.length === 0 && (
          <Card><Text style={ui.body}>No children are linked to your number yet. Ask the school to check the phone number they have for you.</Text></Card>
        )}

        {child && (
          <>
            <Text style={s.childName}>{child.name}</Text>
            <Text style={[ui.muted, { marginBottom: 14 }]}>
              {child.className} · {child.schoolName}{overview?.currentTerm ? ` · ${overview.currentTerm.name}` : ''}
            </Text>

            {/* Fees */}
            <Card style={{ borderColor: owed > 0 ? '#F3C9C9' : colors.border }}>
              <Text style={s.label}>FEES THIS TERM</Text>
              {!overview ? <Text style={ui.muted}>Loading…</Text> : owed > 0 ? (
                <>
                  <Text style={[s.big, { color: colors.red }]}>{cedis(owed)}</Text>
                  <Text style={ui.muted}>still to pay</Text>
                  <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
                    <View style={{ flex: 1 }}><Button title={`Pay ${cedis(owed)}`} onPress={() => tab('fees')} /></View>
                    <View style={{ flex: 1 }}><Button tone="quiet" title="See the bill" onPress={() => tab('fees')} /></View>
                  </View>
                </>
              ) : (
                <>
                  <Text style={[s.big, { color: colors.green }]}>All paid up</Text>
                  <Pressable onPress={() => tab('fees')}>
                    <Text style={ui.muted}>{lastPayment ? `Last payment ${cedis(lastPayment.amountMinor)} on ${day(lastPayment.paidAt)}` : 'No bills this term'}</Text>
                  </Pressable>
                </>
              )}
            </Card>

            {/* Attendance */}
            <Card>
              <Pressable onPress={() => tab('attendance')}>
                <Text style={s.label}>ATTENDANCE</Text>
                {!overview ? <Text style={ui.muted}>Loading…</Text> : rate === null ? <Text style={ui.muted}>No attendance recorded yet this term.</Text> : (
                  <>
                    <Text style={s.big}>{rate}% <Text style={s.bigNote}>present</Text></Text>
                    <Text style={ui.muted}>{att!.absent} absent · {att!.late} late · of {att!.totalDays} school days</Text>
                    <View style={s.bar}>
                      {(['present', 'late', 'excused', 'absent'] as const).map((k) => att![k] > 0 && (
                        <View key={k} style={{ flex: att![k], backgroundColor: DAY[k].color }} />
                      ))}
                    </View>
                    <LastDays attendance={detail?.attendance ?? null} />
                  </>
                )}
              </Pressable>
            </Card>

            {/* Results */}
            <Card>
              <Pressable onPress={() => tab('results')}>
                <Text style={s.label}>RESULTS</Text>
                {!detail ? <Text style={ui.muted}>Loading…</Text> : !latest ? (
                  <Text style={ui.muted}>The school hasn’t published results yet. You’ll get a notification when it does.</Text>
                ) : (
                  <>
                    <Text style={s.big}>{latest.average !== null ? `${latest.average.toFixed(1)}%` : 'Out'} <Text style={s.bigNote}>{latest.position ? `${ordinal(latest.position)} of ${latest.classSize}` : 'average'}</Text></Text>
                    <Text style={ui.muted}>{latest.termName} · {latest.academicYear}</Text>
                    <View style={{ marginTop: 10 }}>
                      {latest.results.slice(0, 4).map((r) => (
                        <View key={r.subject} style={s.subject}>
                          <Text style={ui.body} numberOfLines={1}>{r.subject}</Text>
                          <Text style={s.grade}>{r.grade ?? r.total}</Text>
                        </View>
                      ))}
                    </View>
                    <Text style={s.link}>See all {latest.results.length} subjects{latest.hasReportCard ? ' and the report card' : ''}</Text>
                  </>
                )}
              </Pressable>
            </Card>

            {/* That school's notices */}
            <Text style={s.section}>From {child.schoolName}</Text>
            {schoolNotices.length === 0 ? <Card><Text style={ui.muted}>No notices yet.</Text></Card> : schoolNotices.map((n) => (
              <Pressable key={n.id} onPress={actions.onOpenNotices}>
                <Card style={n.kind === 'emergency' ? { borderColor: '#FCA5A5' } : undefined}>
                  <Text style={ui.muted}>{day(n.createdAt)}{n.kind === 'emergency' ? ' · EMERGENCY' : n.kind === 'pta' ? ' · PTA meeting' : ''}</Text>
                  <Text style={s.noticeTitle}>{n.title}</Text>
                  <Text style={ui.body} numberOfLines={2}>{n.body}</Text>
                </Card>
              </Pressable>
            ))}
          </>
        )}
      </View>
    </ScrollView>
  )
}

/** The last ten school days as coloured squares, oldest on the left. */
function LastDays({ attendance }: { attendance: Attendance | null }) {
  const days = [...(attendance?.days ?? [])].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10).reverse()
  if (days.length === 0) return null
  return (
    <View style={{ marginTop: 12 }}>
      <Text style={[ui.muted, { marginBottom: 6 }]}>Last {days.length} school days</Text>
      <View style={{ flexDirection: 'row', gap: 5 }}>
        {days.map((d) => (
          <View key={d.date} style={{ alignItems: 'center', gap: 3 }} accessibilityLabel={`${day(d.date)}: ${DAY[d.status]?.label ?? d.status}`}>
            <View style={{ width: 22, height: 22, borderRadius: 5, backgroundColor: DAY[d.status]?.color ?? colors.border }} />
            <Text style={{ fontSize: 10, color: colors.textMuted }}>{new Date(`${d.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' })}</Text>
          </View>
        ))}
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16 },
  signOut: { color: colors.crimsonMid, fontWeight: '700', fontSize: 14 },
  kids: { paddingHorizontal: 16, paddingVertical: 12, gap: 14 },
  kid: { alignItems: 'center', width: 64 },
  avatar: { width: 56, height: 56, borderRadius: 28, backgroundColor: colors.goldPale, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' },
  avatarOn: { backgroundColor: colors.crimson, borderColor: colors.gold },
  avatarText: { fontFamily: serif, fontSize: 22, fontWeight: '700', color: colors.crimson },
  dot: { position: 'absolute', top: 1, right: 1, width: 12, height: 12, borderRadius: 6, backgroundColor: colors.red, borderWidth: 2, borderColor: colors.cream },
  kidName: { marginTop: 5, fontSize: 13, color: colors.textSoft, fontWeight: '600' },
  kidNameOn: { color: colors.crimson, fontWeight: '800' },
  childName: { fontFamily: serif, fontSize: 24, fontWeight: '700', color: colors.text },
  label: { fontSize: 11, fontWeight: '800', letterSpacing: 0.6, color: colors.textMuted, marginBottom: 6 },
  big: { fontSize: 26, fontWeight: '800', color: colors.text },
  bigNote: { fontSize: 15, fontWeight: '600', color: colors.textSoft },
  bar: { flexDirection: 'row', height: 8, borderRadius: 4, overflow: 'hidden', marginTop: 10, backgroundColor: colors.border },
  subject: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, gap: 12 },
  grade: { fontSize: 14, fontWeight: '800', color: colors.crimson },
  link: { color: colors.crimsonMid, fontWeight: '700', marginTop: 10 },
  section: { fontFamily: serif, fontSize: 17, fontWeight: '700', color: colors.text, marginTop: 8, marginBottom: 10 },
  noticeTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginVertical: 4 },
})
