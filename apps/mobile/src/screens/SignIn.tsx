// Sign in with the phone number the school has, and the 6-digit code sent by SMS.
import { useEffect, useState } from 'react'
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { api } from '../api'
import { API_URL } from '../config'
import { colors, serif } from '../theme'
import { Button, Problem, styles as ui } from '../ui'

const RESEND_SECONDS = 60

export default function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'phone' | 'code'>('phone')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [wait, setWait] = useState(0)

  useEffect(() => {
    if (wait <= 0) return
    const t = setTimeout(() => setWait((w) => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])

  async function sendCode() {
    setError('')
    if (phone.replace(/\D/g, '').length < 9) { setError('Enter the phone number the school has for you, e.g. 024 123 4567.'); return }
    setBusy(true)
    try {
      await api.requestCode(phone)
      setStep('code'); setCode(''); setWait(RESEND_SECONDS)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send the code.')
    } finally { setBusy(false) }
  }

  async function verify() {
    setError('')
    if (!/^\d{6}$/.test(code)) { setError('The code is 6 digits.'); return }
    setBusy(true)
    try {
      await api.verifyCode(phone, code)
      onSignedIn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign in.')
    } finally { setBusy(false) }
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.cream }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={local.wrap} keyboardShouldPersistTaps="handled">
        <View style={local.brand}>
          <Text style={local.brandTitle}>Parents</Text>
          <Text style={local.brandSub}>Your child’s school, on your phone</Text>
        </View>

        {step === 'phone' ? (
          <View style={local.form}>
            <Text style={local.label}>Your phone number</Text>
            <TextInput
              value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber"
              placeholder="024 123 4567" placeholderTextColor={colors.textMuted} style={local.input} maxLength={20}
            />
            <Text style={ui.muted}>Use the number the school has on record for you. We’ll text you a code.</Text>
            {error ? <Problem text={error} /> : null}
            <Button title={busy ? 'Sending…' : 'Send code'} onPress={sendCode} disabled={busy} />
            {__DEV__ && <Text style={[ui.muted, { textAlign: 'center' }]}>Development · API {API_URL}</Text>}
          </View>
        ) : (
          <View style={local.form}>
            <Text style={local.label}>Enter the code sent to {phone}</Text>
            <TextInput
              value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad"
              autoComplete="sms-otp" textContentType="oneTimeCode" placeholder="••••••" placeholderTextColor={colors.textMuted}
              style={[local.input, local.code]} maxLength={6} autoFocus
            />
            <Text style={ui.muted}>If this number is registered with a school, the code arrives within a minute.</Text>
            {error ? <Problem text={error} /> : null}
            <Button title={busy ? 'Signing in…' : 'Sign in'} onPress={verify} disabled={busy} />
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}><Button tone="quiet" title={wait > 0 ? `Resend in ${wait}s` : 'Resend code'} onPress={sendCode} disabled={busy || wait > 0} /></View>
              <View style={{ flex: 1 }}><Button tone="quiet" title="Other number" onPress={() => { setStep('phone'); setError('') }} disabled={busy} /></View>
            </View>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const local = StyleSheet.create({
  wrap: { flexGrow: 1, justifyContent: 'center', padding: 24 },
  brand: { backgroundColor: colors.crimson, borderRadius: 18, padding: 26, marginBottom: 24, borderBottomWidth: 4, borderBottomColor: colors.gold },
  brandTitle: { fontFamily: serif, fontSize: 30, fontWeight: '700', color: colors.gold },
  brandSub: { color: '#fff', fontSize: 15, marginTop: 4, opacity: 0.9 },
  form: { gap: 14 },
  label: { fontSize: 15, fontWeight: '700', color: colors.text },
  input: { backgroundColor: colors.surface, borderWidth: 1.5, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 13, fontSize: 18, color: colors.text },
  code: { fontSize: 26, letterSpacing: 10, textAlign: 'center' },
})
