// Small building blocks shared by the screens.
import { ActivityIndicator, Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native'
import { colors, serif } from './theme'

/** A chevron drawn as a shape (two borders of a turned square), pointing left or right. */
export function Chevron({ direction = 'right', size = 10, color = colors.textMuted }: { direction?: 'left' | 'right'; size?: number; color?: string }) {
  return (
    <View
      accessible={false}
      style={{
        width: size, height: size, borderColor: color, borderTopWidth: 2, borderRightWidth: 2,
        transform: [{ rotate: direction === 'right' ? '45deg' : '-135deg' }],
        marginHorizontal: size * 0.3,
      }}
    />
  )
}

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return <Text style={styles.sectionTitle}>{children}</Text>
}

export function Button({ title, onPress, disabled, tone = 'primary' }: { title: string; onPress: () => void; disabled?: boolean; tone?: 'primary' | 'quiet' | 'danger' }) {
  const bg = tone === 'primary' ? colors.crimson : tone === 'danger' ? colors.red : colors.surface
  const fg = tone === 'quiet' ? colors.crimson : '#fff'
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, borderColor: tone === 'quiet' ? colors.border : bg, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 }]}
    >
      <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
    </Pressable>
  )
}

export function Pill({ text, color, bg }: { text: string; color: string; bg: string }) {
  return <View style={[styles.pill, { backgroundColor: bg }]}><Text style={[styles.pillText, { color }]}>{text}</Text></View>
}

export function Loading({ text = 'Loading…' }: { text?: string }) {
  return (
    <View style={styles.center}>
      <ActivityIndicator color={colors.crimson} />
      <Text style={styles.muted}>{text}</Text>
    </View>
  )
}

export function Problem({ text }: { text: string }) {
  return <View style={styles.problem}><Text style={styles.problemText}>{text}</Text></View>
}

/** Shown when the screen shows what was saved on the phone because there is no connection. */
export function SavedNotice() {
  return <View style={styles.saved}><Text style={styles.savedText}>No connection: showing what was last saved on this phone.</Text></View>
}

export function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, strong && { fontWeight: '700', color: colors.text }]}>{value}</Text>
    </View>
  )
}

export const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 16, marginBottom: 12 },
  sectionTitle: { fontFamily: serif, fontSize: 17, fontWeight: '700', color: colors.text, marginBottom: 10 },
  button: { borderRadius: 10, borderWidth: 1, paddingVertical: 13, paddingHorizontal: 18, alignItems: 'center' },
  buttonText: { fontSize: 15, fontWeight: '700' },
  pill: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 3 },
  pillText: { fontSize: 11, fontWeight: '700', letterSpacing: 0.4, textTransform: 'uppercase' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 },
  muted: { color: colors.textMuted, fontSize: 13 },
  body: { color: colors.textSoft, fontSize: 14, lineHeight: 21 },
  problem: { backgroundColor: colors.redBg, borderRadius: 10, padding: 12, marginBottom: 12 },
  problemText: { color: colors.red, fontSize: 14 },
  saved: { backgroundColor: colors.amberBg, borderRadius: 10, padding: 10, marginBottom: 12 },
  savedText: { color: colors.amber, fontSize: 13 },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 6, gap: 12 },
  rowLabel: { color: colors.textSoft, fontSize: 14, flexShrink: 1 },
  rowValue: { color: colors.textSoft, fontSize: 14 },
})
