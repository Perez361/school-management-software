// How the small forms on the bill and pupil pages look (Credit, GiveBack, Enrolment).
export const small: React.CSSProperties = { padding: '4px 10px', borderRadius: 7, border: '1px solid var(--border)', background: 'var(--surface)', fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap' }
export const field: React.CSSProperties = { padding: '8px 12px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box', width: '100%' }
export const label: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }
export const note = (bad = false): React.CSSProperties => ({ fontFamily: 'var(--font-body)', fontSize: 12, color: bad ? '#b91c1c' : 'var(--text-secondary)', lineHeight: 1.5 })
export const button = (primary: boolean, off = false): React.CSSProperties => ({
  padding: '9px 16px', borderRadius: 8, border: primary ? 'none' : '1px solid var(--border)', background: primary ? 'var(--navy)' : 'var(--surface)',
  color: primary ? 'var(--gold-pale)' : 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700,
  cursor: off ? 'not-allowed' : 'pointer', opacity: off ? 0.6 : 1, whiteSpace: 'nowrap',
})
