'use client'
// Where parents' online fee payments go: the school's bank account or mobile
// money wallet, set up as a Paystack subaccount. Administrators only.
import { useEffect, useState } from 'react'
import { CheckCircle2, Wallet } from 'lucide-react'
import { api, type PayoutBank, type PayoutInfo } from '@/lib/api'

const labelStyle: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }
const inputStyle: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', boxSizing: 'border-box' }
const note: React.CSSProperties = { fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.6 }

type Kind = 'bank' | 'mobile_money'

export function OnlinePaymentsSection({ sectionStyle, header }: { sectionStyle: React.CSSProperties; header: (icon: React.ReactNode, title: string, subtitle: string) => React.ReactNode }) {
  const [info, setInfo] = useState<PayoutInfo | null>(null)
  const [editing, setEditing] = useState(false)
  const [kind, setKind] = useState<Kind>('mobile_money')
  const [banks, setBanks] = useState<PayoutBank[]>([])
  const [bankCode, setBankCode] = useState('')
  const [accountNumber, setAccountNumber] = useState('')
  const [accountName, setAccountName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    api.getPayouts().then(setInfo).catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)))
  }, [])

  useEffect(() => {
    if (!editing) return
    let stale = false
    api.getPayoutBanks(kind)
      .then((list) => { if (!stale) { setBanks(list); setError('') } })
      .catch((e: unknown) => { if (!stale) { setBanks([]); setError(e instanceof Error ? e.message : String(e)) } })
    return () => { stale = true }
  }, [editing, kind])

  function startEditing() {
    const a = info?.account
    setKind(a?.kind ?? 'mobile_money')
    setBankCode(a?.bankCode ?? '')
    setAccountNumber('')
    setAccountName(a?.accountName ?? '')
    setError('')
    setEditing(true)
  }

  async function save() {
    setError('')
    const digits = accountNumber.replace(/\s+/g, '')
    if (!bankCode) { setError(kind === 'mobile_money' ? 'Choose the mobile money provider.' : 'Choose the bank.'); return }
    if (!/^[0-9]{6,20}$/.test(digits)) { setError(kind === 'mobile_money' ? 'Enter the mobile money number, digits only, e.g. 0241234567.' : 'Enter the account number, digits only.'); return }
    if (accountName.trim().length < 2) { setError('Enter the name on the account.'); return }
    setSaving(true)
    try {
      const account = await api.savePayout({ kind, bankCode, accountNumber: digits, accountName: accountName.trim() })
      setInfo((i) => (i ? { ...i, account } : i))
      setEditing(false)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setSaving(false)
    }
  }

  const pricing = info?.pricing
  const account = info?.account

  return (
    <div style={sectionStyle}>
      {header(<Wallet size={15} color="var(--gold)" />, 'Online Fee Payments', 'Where parents’ fee payments through Paystack are paid out')}
      <div style={{ padding: 22, display: 'flex', flexDirection: 'column', gap: 14 }}>
        {loadError && <div style={{ ...note, color: '#b91c1c' }}>{loadError}</div>}
        {info && !info.paymentsEnabled && (
          <div style={{ ...note, color: '#92400e' }}>Online payment is not switched on for this system yet. Contact support.</div>
        )}

        {info && !editing && (
          account ? (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 14px', borderRadius: 10, background: account.isActive ? 'rgba(22,163,74,0.07)' : 'var(--surface-2)', border: `1px solid ${account.isActive ? 'rgba(22,163,74,0.25)' : 'var(--border-soft)'}` }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700, color: 'var(--navy)' }}>
                  {account.isActive && <CheckCircle2 size={14} color="#15803d" />}
                  {account.bankName} · {account.accountNumber}
                </div>
                <div style={{ ...note, fontSize: 11 }}>{account.accountName}{account.isActive ? ' · parents can pay online' : ' · not active yet'}</div>
              </div>
              <button type="button" onClick={startEditing} style={{ padding: '6px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}>Change</button>
            </div>
          ) : (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <div style={note}>Parents can’t pay fees online until you add the school’s mobile money number or bank account.</div>
              <button type="button" onClick={startEditing} disabled={!info.paymentsEnabled} style={{ flexShrink: 0, padding: '8px 14px', borderRadius: 8, border: 'none', background: info.paymentsEnabled ? 'var(--navy)' : 'var(--surface-2)', color: info.paymentsEnabled ? 'var(--gold-pale)' : 'var(--text-muted)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, cursor: info.paymentsEnabled ? 'pointer' : 'not-allowed' }}>Set up</button>
            </div>
          )
        )}

        {editing && (
          <>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['mobile_money', 'bank'] as const).map((k) => (
                <button key={k} type="button" onClick={() => { setKind(k); setBankCode('') }} style={{ flex: 1, padding: '9px', borderRadius: 8, border: `1.5px solid ${kind === k ? 'var(--navy)' : 'var(--border)'}`, background: kind === k ? 'var(--gold-pale)' : 'var(--surface-2)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  {k === 'mobile_money' ? 'Mobile money' : 'Bank account'}
                </button>
              ))}
            </div>
            <div>
              <label style={labelStyle}>{kind === 'mobile_money' ? 'Provider' : 'Bank'}</label>
              <select value={bankCode} onChange={(e) => setBankCode(e.target.value)} style={{ ...inputStyle, cursor: 'pointer' }}>
                <option value="">{banks.length ? 'Choose…' : 'Loading…'}</option>
                {banks.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
              </select>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(180px,1fr))', gap: 14 }}>
              <div>
                <label style={labelStyle}>{kind === 'mobile_money' ? 'Mobile money number' : 'Account number'}</label>
                <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} inputMode="numeric" style={inputStyle} placeholder={kind === 'mobile_money' ? 'e.g. 0241234567' : 'e.g. 1234567890123'} />
              </div>
              <div>
                <label style={labelStyle}>Name on the account</label>
                <input value={accountName} onChange={(e) => setAccountName(e.target.value)} style={inputStyle} placeholder="e.g. Ambassadors Christian School" />
              </div>
            </div>
            {error && <div style={{ ...note, color: '#b91c1c' }}>{error}</div>}
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" onClick={save} disabled={saving} style={{ padding: '9px 18px', borderRadius: 8, border: 'none', background: saving ? 'var(--surface-2)' : 'var(--navy)', color: saving ? 'var(--text-muted)' : 'var(--gold-pale)', fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 700, cursor: saving ? 'not-allowed' : 'pointer' }}>
                {saving ? 'Saving with Paystack…' : 'Save'}
              </button>
              <button type="button" onClick={() => setEditing(false)} disabled={saving} style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 13, cursor: 'pointer' }}>Cancel</button>
            </div>
          </>
        )}

        {pricing && (
          <div style={{ ...note, fontSize: 11, color: 'var(--text-muted)' }}>
            Parents pay Paystack’s {pricing.paystackPercent}% fee on top of what they owe, so invoices are paid in full.
            The platform keeps {pricing.commissionPercent}% of each online payment; the rest is paid to this account by Paystack.
            Cash paid at the school has no charges.
          </div>
        )}
      </div>
    </div>
  )
}
