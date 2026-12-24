// The parents' app: sign in by SMS code, then the parent's children (records,
// results, attendance, fees) and notices from the school. A small stack of
// screens is kept in state; the Android back button goes back one.
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Alert, AppState, BackHandler, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import { hasSavedSession, resumeSession, setSignedOutHandler, signOut } from './src/api'
import { cedis, firstName } from './src/format'
import { onNotificationTap, registerForPush, unregisterPush } from './src/notifications'
import { checkPayment, dismissPayment, forgetPayment, isSettled, resumePayment, usePaymentProgress } from './src/payments'
import Child, { type ChildTab } from './src/screens/Child'
import Home from './src/screens/Home'
import HomeVariants from './src/screens/home-prototype/HomeVariants'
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
    setSignedOutHandler(() => { void forgetPayment(); setStack([{ name: 'home' }]); setState('signedOut') })
    void (async () => {
      if (!(await hasSavedSession())) { setState('signedOut'); return }
      const ok = await resumeSession().catch(() => true) // the phone's storage failed: try again later
      setState(ok ? 'signedIn' : 'signedOut')
    })()
  }, [])

  useEffect(() => {
    if (state === 'signedIn') void registerForPush()
  }, [state])

  // A fee payment in progress: carried on if the phone closed the app during it,
  // checked again whenever the app comes back (e.g. after approving mobile
  // money), and its outcome told once.
  const payment = usePaymentProgress()
  useEffect(() => {
    if (state !== 'signedIn') return
    void resumePayment()
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void checkPayment() })
    return () => sub.remove()
  }, [state])
  const told = useRef<string | null>(null)
  useEffect(() => {
    if (!payment || !isSettled(payment.watch.state) || told.current === payment.payment.reference) return
    told.current = payment.payment.reference
    Alert.alert(payment.message.title, payment.message.text, [{ text: 'OK', onPress: dismissPayment }], { onDismiss: dismissPayment })
  }, [payment])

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
    await forgetPayment()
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
      {payment && !isSettled(payment.watch.state) && (
        <View style={local.payment} accessibilityLiveRegion="polite">
          <ActivityIndicator size="small" color={colors.crimson} />
          <View style={{ flex: 1 }}>
            <Text style={local.paymentTitle}>{payment.message.title} · {cedis(payment.payment.chargedMinor)} for {firstName(payment.payment.childName)}</Text>
            <Text style={local.paymentText}>{payment.message.text}</Text>
          </View>
        </View>
      )}
      {screen.name === 'home' && (
        // PROTOTYPE: in development, a floating bar flips between new home screen designs.
        <HomeVariants
          current={(
            <Home
              onOpenChild={(id, name) => push({ name: 'child', id, title: name, tab: 'overview' })}
              onOpenNotices={() => push({ name: 'notices' })}
              onSignOut={doSignOut}
            />
          )}
          onOpenChild={(id, name) => push({ name: 'child', id, title: name, tab: 'overview' })}
          onOpenTab={(id, name, tab) => push({ name: 'child', id, title: name, tab })}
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
  payment: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.goldPale, borderBottomWidth: 1, borderBottomColor: colors.border },
  paymentTitle: { fontSize: 14, fontWeight: '700', color: colors.text },
  paymentText: { fontSize: 13, color: colors.textSoft, marginTop: 1 },
})
