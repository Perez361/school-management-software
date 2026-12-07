// Notices from the school: PTA meetings, events, emergencies.
import { useCallback, useEffect, useState } from 'react'
import { RefreshControl, ScrollView, Text, View } from 'react-native'
import { api, isOffline, type Notice } from '../api'
import { day } from '../format'
import { colors } from '../theme'
import { Card, Loading, Pill, Problem, SavedNotice, styles as ui } from '../ui'

const KIND: Record<Notice['kind'], { label: string; color: string; bg: string }> = {
  general: { label: 'Notice', color: colors.text, bg: colors.goldPale },
  pta: { label: 'PTA meeting', color: colors.blue, bg: colors.blueBg },
  event: { label: 'Event', color: colors.green, bg: colors.greenBg },
  emergency: { label: 'Emergency', color: colors.red, bg: colors.redBg },
}

export function NoticeItem({ notice }: { notice: Notice }) {
  const k = KIND[notice.kind]
  return (
    <Card style={notice.kind === 'emergency' ? { borderColor: '#FCA5A5' } : undefined}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
        <Pill text={k.label} color={k.color} bg={k.bg} />
        <Text style={ui.muted}>{day(notice.createdAt)}</Text>
      </View>
      <Text style={{ fontSize: 16, fontWeight: '700', color: colors.text, marginBottom: 4 }}>{notice.title}</Text>
      <Text style={ui.body}>{notice.body}</Text>
      <Text style={[ui.muted, { marginTop: 8 }]}>{notice.schoolName}{notice.className ? ` · parents of ${notice.className}` : ''}</Text>
    </Card>
  )
}

export default function Notices() {
  const [notices, setNotices] = useState<Notice[] | null>(null)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      const r = await api.notices()
      setNotices(r.data); setSaved(r.saved)
    } catch (e) {
      setError(isOffline(e) ? 'No connection, and no notices saved on this phone yet.' : e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  if (!notices && !error) return <Loading />
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.cream }} contentContainerStyle={{ padding: 16 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false) }} tintColor={colors.crimson} />}>
      {saved && <SavedNotice />}
      {error ? <Problem text={error} /> : null}
      {notices?.length === 0 && <Card><Text style={ui.muted}>No notices from the school yet.</Text></Card>}
      {notices?.map((n) => <NoticeItem key={n.id} notice={n} />)}
    </ScrollView>
  )
}
