// The parents' app: sign in by SMS code, then the parent's children (records,
// results, attendance, fees) and notices from the school. A small stack of
// screens is kept in state; the Android back button goes back one.
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useState } from 'react'
import { BackHandler, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { hasSavedSession, resumeSession, setSignedOutHandler, signOut } from './src/api'
import { onNotificationTap, registerForPush, unregisterPush } from './src/notifications'
import Child, { type ChildTab } from './src/screens/Child'
import Home from './src/screens/Home'
import Notices from './src/screens/Notices'
import SignIn from './src/screens/SignIn'
import { colors, serif } from './src/theme'
import { Chevron, Loading } from './src/ui'

type Screen =
  | { name: 'home' }
  | { name: 'child'; id: string; title: string; tab: ChildTab }
  | { name: 'notices' }

export default function App() {
  return <SafeAreaProvider><Main /></SafeAreaProvider>
}

function Main() {
  const [state, setState] = useState<'starting' | 'signedOut' | 'signedIn'>('starting')
  const [stack, setStack] = useState<Screen[]>([{ name: 'home' }])
  const screen = stack[stack.length - 1]

  const push = useCallback((s: Screen) => setStack((st) => [...st, s]), [])
  const back = useCallback(() => setStack((st) => (st.length > 1 ? st.slice(0, -1) : st)), [])

  // Start: renew a saved session (or keep it, offline: saved data is shown).
  useEffect(() => {
    setSignedOutHandler(() => { setStack([{ name: 'home' }]); setState('signedOut') })
    void (async () => {
      if (!(await hasSavedSession())) { setState('signedOut'); return }
      const ok = await resumeSession().catch(() => true) // offline: carry on with what is saved
      setState(ok ? 'signedIn' : 'signedOut')
    })()
  }, [])

  useEffect(() => {
    if (state === 'signedIn') void registerForPush()
  }, [state])

  // A tapped notification opens the matching screen.
  useEffect(() => onNotificationTap((data) => {
    if (data.screen === 'notices') push({ name: 'notices' })
    else if (typeof data.studentId === 'string' && (data.screen === 'fees' || data.screen === 'results')) {
      push({ name: 'child', id: data.studentId, title: 'Your child', tab: data.screen })
    }
  }), [push])

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length > 1) { back(); return true }
      return false
    })
    return () => sub.remove()
  }, [stack, back])

  async function doSignOut() {
    await unregisterPush()
    await signOut()
    setStack([{ name: 'home' }])
    setState('signedOut')
  }

  if (state === 'starting') return <SafeAreaView style={local.root}><StatusBar style="dark" /><Loading text="Opening…" /></SafeAreaView>
  if (state === 'signedOut') return <SafeAreaView style={local.root}><StatusBar style="dark" /><SignIn onSignedIn={() => setState('signedIn')} /></SafeAreaView>

  const title = screen.name === 'child' ? screen.title : screen.name === 'notices' ? 'Notices' : null
  return (
    // Crimson behind the phone's status bar (light icons), cream below the top bar.
    <SafeAreaView style={local.top} edges={['top', 'left', 'right']}>
      <StatusBar style="light" />
      <View style={local.bar}>
        {stack.length > 1
          ? <Pressable onPress={back} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back"><View style={local.backRow}><Chevron direction="left" size={9} color={colors.gold} /><Text style={local.back}>Back</Text></View></Pressable>
          : <Text style={local.brand}>Parents</Text>}
        {title && <Text style={local.title} numberOfLines={1}>{title}</Text>}
        <View style={{ width: 72 }} />
      </View>
      <SafeAreaView style={local.root} edges={['bottom']}>
      {screen.name === 'home' && (
        <Home
          onOpenChild={(id, name) => push({ name: 'child', id, title: name, tab: 'overview' })}
          onOpenNotices={() => push({ name: 'notices' })}
          onSignOut={doSignOut}
        />
      )}
      {screen.name === 'child' && (
        <Child id={screen.id} name={screen.title} tab={screen.tab}
          onTab={(tab) => setStack((st) => [...st.slice(0, -1), { ...screen, tab }])} />
      )}
      {screen.name === 'notices' && <Notices />}
      </SafeAreaView>
    </SafeAreaView>
  )
}

const local = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.cream },
  top: { flex: 1, backgroundColor: colors.crimson },
  bar: { height: 54, backgroundColor: colors.crimson, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, borderBottomWidth: 3, borderBottomColor: colors.gold },
  brand: { fontFamily: serif, fontSize: 20, fontWeight: '700', color: colors.gold, width: 90 },
  backRow: { flexDirection: 'row', alignItems: 'center', width: 72 },
  back: { color: colors.gold, fontSize: 16, fontWeight: '700' },
  title: { flex: 1, textAlign: 'center', color: '#fff', fontSize: 16, fontWeight: '700' },
})
