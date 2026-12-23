// PROTOTYPE ONLY: a floating bar for flipping between UI variants of a screen.
// React Native has no URL to hold the choice, so it is kept in memory for
// this run of the app: it survives moving between screens, not a reload.
// Shown only in development builds (__DEV__). Delete it with the prototype.
import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { Chevron } from './ui'

export interface PrototypeVariant {
  key: string
  name: string
}

const remembered = new Map<string, string>()

/** The variant picked for a screen, remembered while the app runs. */
export function usePrototypeVariant(screen: string, fallback: string): [string, (key: string) => void] {
  const [key, setKey] = useState(() => remembered.get(screen) ?? fallback)
  return [key, (next: string) => { remembered.set(screen, next); setKey(next) }]
}

export function PrototypeSwitcher({ variants, current, onChange }: {
  variants: PrototypeVariant[]
  current: string
  onChange: (key: string) => void
}) {
  if (!__DEV__) return null
  const index = Math.max(0, variants.findIndex((v) => v.key === current))
  const go = (step: number) => onChange(variants[(index + step + variants.length) % variants.length].key)
  const variant = variants[index]
  return (
    <View pointerEvents="box-none" style={styles.wrap}>
      <View style={styles.bar} accessibilityRole="toolbar" accessibilityLabel="Prototype variants">
        <Pressable onPress={() => go(-1)} hitSlop={10} style={styles.arrow} accessibilityRole="button" accessibilityLabel="Previous variant">
          <Chevron direction="left" size={8} color="#fff" />
        </Pressable>
        <Text style={styles.label} numberOfLines={1}>
          <Text style={styles.key}>{variant.key}</Text> ({variant.name}) <Text style={styles.count}>{index + 1}/{variants.length}</Text>
        </Text>
        <Pressable onPress={() => go(1)} hitSlop={10} style={styles.arrow} accessibilityRole="button" accessibilityLabel="Next variant">
          <Chevron direction="right" size={8} color="#fff" />
        </Pressable>
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 18, alignItems: 'center' },
  bar: {
    flexDirection: 'row', alignItems: 'center', gap: 4, padding: 5, borderRadius: 999, backgroundColor: '#111827',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8,
  },
  arrow: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' },
  label: { color: '#fff', fontSize: 13, paddingHorizontal: 6, maxWidth: 230 },
  key: { fontWeight: '800' },
  count: { color: 'rgba(255,255,255,0.5)' },
})
