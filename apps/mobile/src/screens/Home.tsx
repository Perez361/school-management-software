// The parent's children (in every school) and the latest notices.
import { useCallback, useEffect, useState } from 'react'
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native'
import { leftMark } from '../../../../packages/shared/src/people'
import { api, isOffline, type Me, type Notice } from '../api'
import { day } from '../format'
import { colors, serif } from '../theme'
import { Card, Chevron, Loading, Pill, Problem, SavedNotice, SectionTitle, styles as ui } from '../ui'
import { NoticeItem } from './Notices'

export default function Home({ onOpenChild, onOpenNotices, onSignOut }: {
  onOpenChild: (id: string, name: string) => void
  onOpenNotices: () => void
  onSignOut: () => void
}) {
  const [me, setMe] = useState<Me | null>(null)
  const [notices, setNotices] = useState<Notice[]>([])
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      const [m, n] = await Promise.all([api.me(), api.notices().catch(() => ({ data: [] as Notice[], saved: true }))])
      setMe(m.data); setNotices(n.data); setSaved(m.saved)
    } catch (e) {
      setError(isOffline(e) ? 'No connection, and nothing saved on this phone yet. Try again when you are online.' : e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  async function refresh() { setRefreshing(true); await load(); setRefreshing(false) }

  if (!me && !error) return <Loading />

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ padding: 16, paddingTop: 20 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.crimson} />}>
      <View style={local.top}>
        <View style={{ flex: 1 }}>
          <Text style={local.hello}>Hello{me ? `, ${me.parent.name.split(' ')[0]}` : ''}</Text>
          <Text style={ui.muted}>{me ? `${me.children.length} ${me.children.length === 1 ? 'child' : 'children'}` : ''}</Text>
        </View>
        <Pressable onPress={onSignOut} accessibilityRole="button"><Text style={local.signOut}>Sign out</Text></Pressable>
      </View>
      {saved && <SavedNotice />}
      {error ? <Problem text={error} /> : null}

      {me && me.children.length === 0 && (
        <Card><Text style={ui.body}>No children are linked to your number yet. Ask the school to check the phone number they have for you.</Text></Card>
      )}
      {me?.children.map((c) => (
        <Pressable key={c.id} onPress={() => onOpenChild(c.id, c.name)} accessibilityRole="button">
          {({ pressed }) => (
            <Card style={[local.child, pressed && { opacity: 0.85 }]}>
              <View style={local.avatar}><Text style={local.avatarText}>{c.name.trim().charAt(0).toUpperCase()}</Text></View>
              <View style={{ flex: 1 }}>
                <Text style={local.childName}>{c.name}</Text>
                <Text style={ui.muted}>{c.className} · {c.schoolName}</Text>
              </View>
              {leftMark(c.status ?? 'active') && <Pill text={leftMark(c.status ?? 'active')!} color={colors.crimson} bg={colors.goldPale} />}
              <Chevron />
            </Card>
          )}
        </Pressable>
      ))}

      <View style={local.noticesHead}>
        <SectionTitle>Notices</SectionTitle>
        {notices.length > 2 && <Pressable onPress={onOpenNotices}><Text style={local.link}>See all</Text></Pressable>}
      </View>
      {notices.length === 0
        ? <Card><Text style={ui.muted}>No notices from the school yet.</Text></Card>
        : notices.slice(0, 2).map((n) => <NoticeItem key={n.id} notice={n} />)}
      {notices.length > 0 && <Text style={[ui.muted, { textAlign: 'center', marginTop: 4 }]}>Latest: {day(notices[0].createdAt)}</Text>}
    </ScrollView>
  )
}

const local = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', marginBottom: 16 },
  hello: { fontFamily: serif, fontSize: 24, fontWeight: '700', color: colors.text },
  signOut: { color: colors.crimsonMid, fontWeight: '700', fontSize: 14 },
  child: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  avatar: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.goldPale, borderWidth: 1, borderColor: colors.gold, alignItems: 'center', justifyContent: 'center' },
  avatarText: { fontFamily: serif, fontSize: 20, fontWeight: '700', color: colors.crimson },
  childName: { fontSize: 17, fontWeight: '700', color: colors.text },
  noticesHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', marginTop: 12 },
  link: { color: colors.crimsonMid, fontWeight: '700' },
})
