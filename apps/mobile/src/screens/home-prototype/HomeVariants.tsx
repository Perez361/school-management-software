// PROTOTYPE: three new designs of the parents' home screen, flipped with the
// floating bar at the bottom (development builds only). "current" is the home
// screen as it is today. Store and preview builds always show today's screen.
//
// Throwaway: once a design wins, rewrite it properly in Home.tsx and delete
// this folder and src/PrototypeSwitcher.tsx.
import type { ReactNode } from 'react'
import { View } from 'react-native'
import { PrototypeSwitcher, usePrototypeVariant, type PrototypeVariant } from '../../PrototypeSwitcher'
import { useHomeData, type HomeActions } from './data'
import VariantA from './VariantA'
import VariantB from './VariantB'
import VariantC from './VariantC'

const VARIANTS: PrototypeVariant[] = [
  { key: 'current', name: 'today’s home' },
  { key: 'A', name: 'Child cards' },
  { key: 'B', name: 'What’s new' },
  { key: 'C', name: 'One child at a time' },
]

export default function HomeVariants({ current, ...actions }: HomeActions & { current: ReactNode }) {
  const [key, setKey] = usePrototypeVariant('home', 'current')
  if (!__DEV__) return <>{current}</>
  return (
    <View style={{ flex: 1 }}>
      {key === 'current' ? current : <NewHome variant={key} actions={actions} />}
      <PrototypeSwitcher variants={VARIANTS} current={key} onChange={setKey} />
    </View>
  )
}

/** Loads once; flipping between A, B and C keeps the data. */
function NewHome({ variant, actions }: { variant: string; actions: HomeActions }) {
  const data = useHomeData()
  if (variant === 'A') return <VariantA data={data} actions={actions} />
  if (variant === 'B') return <VariantB data={data} actions={actions} />
  return <VariantC data={data} actions={actions} />
}
