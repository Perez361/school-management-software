// A pupil's place in a ranking: the number in a circle, tinted gold, silver
// or bronze for the top three. Uses the real position, so tied pupils share it.
const TINTS: Record<number, { bg: string; border: string; color: string }> = {
  1: { bg: 'rgba(201,168,76,0.18)', border: '#C9A84C', color: '#8a6d1f' },
  2: { bg: 'rgba(148,163,184,0.2)', border: '#94a3b8', color: '#475569' },
  3: { bg: 'rgba(180,83,9,0.12)', border: '#c2773a', color: '#9a4f12' },
}

export default function RankBadge({ position, size = 26 }: { position: number; size?: number }) {
  const tint = TINTS[position]
  return (
    <div
      aria-label={`Position ${position}`}
      style={{
        width: size, height: size, borderRadius: '50%', flexShrink: 0,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
        fontFamily: 'var(--font-body)', fontSize: size <= 26 ? 11 : 12, fontWeight: 700,
        background: tint?.bg ?? 'var(--surface-2)',
        border: `1.5px solid ${tint?.border ?? 'var(--border)'}`,
        color: tint?.color ?? 'var(--text-muted)',
      }}
    >
      {position}
    </div>
  )
}
