'use client'
import { useCallback, useEffect, useState } from 'react'
import { useForm } from 'react-hook-form'
import { Save, CheckCircle, Building2, Calendar, School as SchoolIcon, Monitor, Plus } from 'lucide-react'
import { api, School, Device } from '@/lib/api'
import { useTerms } from '@/lib/terms'
import { formatAmount, formatDate, toMinor } from '@/lib/format'
import RoleGuard from '@/components/RoleGuard'
import { OnlinePaymentsSection } from './OnlinePayments'
import { UpdatesSection } from '@/components/layout/UpdateNotice'

interface SettingsFormData {
  name: string; motto?: string; address?: string
  phone?: string; email?: string
  reportNextTermName?: string; reportNextTermFee?: string
}

const labelStyle: React.CSSProperties = { display: 'block', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6, letterSpacing: '0.01em' }
const inputStyle: React.CSSProperties = { width: '100%', padding: '9px 13px', background: 'var(--surface-2)', border: '1.5px solid var(--border)', borderRadius: 8, fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-primary)', outline: 'none', transition: 'border-color 0.15s, box-shadow 0.15s', boxSizing: 'border-box' }
const sectionStyle: React.CSSProperties = { background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', marginBottom: 16 }
const sectionHeaderStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 12, padding: '16px 22px', borderBottom: '1px solid var(--border-soft)', background: 'var(--gold-pale)' }
const sectionBodyStyle: React.CSSProperties = { padding: '22px', display: 'flex', flexDirection: 'column', gap: 16 }
const smallButton: React.CSSProperties = { padding: '5px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--navy)', fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }

function SectionHeader({ icon, title, subtitle }: { icon: React.ReactNode; title: string; subtitle: string }) {
  return (
    <div style={sectionHeaderStyle}>
      <div style={{ width: 32, height: 32, borderRadius: 8, background: 'rgba(201,168,76,0.1)', border: '1px solid rgba(201,168,76,0.2)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{icon}</div>
      <div>
        <div style={{ fontFamily: 'var(--font-heading)', fontSize: 14, fontWeight: 700, color: 'var(--navy)' }}>{title}</div>
        <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>{subtitle}</div>
      </div>
    </div>
  )
}

function SettingsForm({ school, onSaved }: { school: School; onSaved: (s: School) => void }) {
  const { register, handleSubmit } = useForm<SettingsFormData>({
    defaultValues: {
      name: school.name, motto: school.motto ?? '', address: school.address ?? '',
      phone: school.phone ?? '', email: school.email ?? '',
      reportNextTermName: school.reportNextTermName ?? '',
      reportNextTermFee: school.reportNextTermFeeMinor ? formatAmount(school.reportNextTermFeeMinor).replace(/,/g, '') : '',
    },
  })
  const [saved, setSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function onSubmit(data: SettingsFormData) {
    setError('')
    const fee = data.reportNextTermFee ? toMinor(data.reportNextTermFee) : 0
    if (fee === null) { setError('Enter the next-term fee as an amount, e.g. 350.00'); return }
    setSaving(true)
    try {
      const updated = await api.updateSchool({
        name: data.name, motto: data.motto || null, address: data.address || null,
        phone: data.phone || null, email: data.email || null,
        reportNextTermName: data.reportNextTermName || null,
        reportNextTermFeeMinor: fee,
      })
      onSaved({ ...school, ...updated })
      setSaved(true); setTimeout(() => setSaved(false), 3000)
    } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setSaving(false) }
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)}>
      {error && <div style={{ marginBottom: 16, padding: '12px 16px', borderRadius: 10, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}

      <div style={sectionStyle}>
        <SectionHeader icon={<Building2 size={15} color="var(--gold)" />} title="School Information" subtitle="Displayed on all generated documents and reports" />
        <div style={sectionBodyStyle}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 14 }}>
            <div><label style={labelStyle}>School Name *</label><input {...register('name', { required: true })} style={inputStyle} placeholder="e.g. Accra Academy School" /></div>
            <div>
              <label style={labelStyle}>School Code</label>
              <input value={school.code} readOnly style={{ ...inputStyle, color: 'var(--text-muted)', cursor: 'default' }} title="Staff type this code to sign in. It cannot be changed." />
            </div>
          </div>
          <div><label style={labelStyle}>School Motto</label><input {...register('motto')} style={inputStyle} placeholder="e.g. Knowledge is Power" /></div>
          <div><label style={labelStyle}>Address</label><input {...register('address')} style={inputStyle} placeholder="P.O. Box 1234, Accra, Ghana" /></div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 14 }}>
            <div><label style={labelStyle}>Phone</label><input {...register('phone')} style={inputStyle} placeholder="+233 XX XXX XXXX" /></div>
            <div><label style={labelStyle}>Email</label><input {...register('email')} type="email" style={inputStyle} placeholder="info@school.edu.gh" /></div>
          </div>
        </div>
      </div>

      <div style={sectionStyle}>
        <SectionHeader icon={<Calendar size={15} color="var(--gold)" />} title="Next Term Fees" subtitle="Set by admin or bursar at end of term — prints on the terminal report card" />
        <div style={{ ...sectionBodyStyle, flexDirection: 'row', flexWrap: 'wrap' } as React.CSSProperties}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label style={labelStyle}>Next Term Name</label>
            <select {...register('reportNextTermName')} style={{ ...inputStyle, cursor: 'pointer' } as React.CSSProperties}>
              <option value="">Not set</option>
              <option value="Term 1">Term 1</option>
              <option value="Term 2">Term 2</option>
              <option value="Term 3">Term 3</option>
            </select>
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label style={labelStyle}>Fees Amount (GH₵)</label>
            <input {...register('reportNextTermFee')} inputMode="decimal" style={inputStyle} placeholder="e.g. 350.00" />
          </div>
        </div>
        <div style={{ padding: '0 22px 16px', fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>
          Leave blank if fees for the next term have not been decided yet.
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
        <button type="submit" disabled={saving} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 22px', background: saving ? 'var(--surface-2)' : 'var(--navy)', color: saving ? 'var(--text-muted)' : 'var(--gold-pale)', border: saving ? '1px solid var(--border)' : 'none', borderRadius: 10, fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, cursor: saving ? 'not-allowed' : 'pointer', boxShadow: saving ? 'none' : '0 2px 10px rgba(139,26,26,0.2)' }}>
          <Save size={15} />{saving ? 'Saving…' : 'Save Settings'}
        </button>
        {saved && <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontFamily: 'var(--font-body)', fontSize: 13, color: '#15803d', fontWeight: 600 }}><CheckCircle size={15} /> Settings saved successfully!</div>}
      </div>
    </form>
  )
}

// The academic calendar: which term is current, and adding the next year.
function CalendarSection() {
  const { years, reload } = useTerms()
  const [busy, setBusy] = useState('')
  const [newYear, setNewYear] = useState('')
  const [error, setError] = useState('')

  async function makeCurrent(termId: string) {
    setBusy(termId); setError('')
    try { await api.updateTerm(termId, { isCurrent: true }); await reload() }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy('') }
  }

  async function addYear() {
    setError('')
    if (!/^\d{4}\/\d{4}$/.test(newYear.trim())) { setError('Write the year as 2027/2028.'); return }
    setBusy('new')
    try { await api.createAcademicYear({ name: newYear.trim() }); setNewYear(''); await reload() }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setBusy('') }
  }

  return (
    <div style={sectionStyle}>
      <SectionHeader icon={<Calendar size={15} color="var(--gold)" />} title="Academic Calendar" subtitle="The current term is the default for CA, results, attendance, fees and reports" />
      <div style={sectionBodyStyle}>
        {error && <div style={{ padding: '10px 14px', borderRadius: 8, background: '#fef2f2', border: '1px solid #fecaca', fontFamily: 'var(--font-body)', fontSize: 13, color: '#b91c1c' }}>{error}</div>}
        {years.map((y) => (
          <div key={y.id}>
            <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>{y.name}</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {y.terms.map((t) => (
                <div key={t.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 12px', borderRadius: 8, background: t.isCurrent ? 'rgba(22,163,74,0.07)' : 'var(--surface-2)', border: `1px solid ${t.isCurrent ? 'rgba(22,163,74,0.25)' : 'var(--border-soft)'}` }}>
                  <span style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>
                    {t.name}{t.startsOn ? <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}> · {formatDate(t.startsOn)} – {formatDate(t.endsOn)}</span> : null}
                  </span>
                  {t.isCurrent
                    ? <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 700, color: '#15803d' }}>Current term</span>
                    : <button type="button" onClick={() => makeCurrent(t.id)} disabled={busy !== ''} style={smallButton}>{busy === t.id ? '…' : 'Make current'}</button>}
                </div>
              ))}
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 160 }}>
            <label style={labelStyle}>Add an academic year (3 terms)</label>
            <input value={newYear} onChange={(e) => setNewYear(e.target.value)} style={inputStyle} placeholder="e.g. 2027/2028" />
          </div>
          <button type="button" onClick={addYear} disabled={busy !== ''} style={{ ...smallButton, padding: '9px 16px', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Plus size={14} /> {busy === 'new' ? 'Adding…' : 'Add year'}
          </button>
        </div>
      </div>
    </div>
  )
}

// Computers that have signed in for this school; removing one signs it out.
function ComputersSection() {
  const [devices, setDevices] = useState<Device[]>([])
  const [busy, setBusy] = useState('')
  const load = useCallback(() => api.getDevices().then(setDevices).catch(() => {}), [])
  useEffect(() => { void load() }, [load])

  async function remove(d: Device) {
    if (!confirm(`Remove "${d.name}"? Anyone signed in on it will be signed out, and it won't be able to sign in again.`)) return
    setBusy(d.id)
    try { await api.revokeDevice(d.id); await load() } finally { setBusy('') }
  }

  return (
    <div style={sectionStyle}>
      <SectionHeader icon={<Monitor size={15} color="var(--gold)" />} title="Computers" subtitle="Computers that have signed in to this school" />
      <div style={{ ...sectionBodyStyle, gap: 8 }}>
        {devices.length === 0 && <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, color: 'var(--text-muted)' }}>No computers yet.</div>}
        {devices.map((d) => (
          <div key={d.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '8px 12px', borderRadius: 8, background: 'var(--surface-2)', border: '1px solid var(--border-soft)', opacity: d.revokedAt ? 0.6 : 1 }}>
            <div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 13, fontWeight: 600, color: 'var(--navy)' }}>{d.name}</div>
              <div style={{ fontFamily: 'var(--font-body)', fontSize: 11, color: 'var(--text-muted)' }}>
                Last used {formatDate(d.lastSeenAt)}{d.activatedByName ? ` · first signed in by ${d.activatedByName}` : ''}{d.appVersion ? ` · v${d.appVersion}` : ''}
              </div>
            </div>
            {d.revokedAt
              ? <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, fontWeight: 600, color: '#b91c1c' }}>Removed</span>
              : <button type="button" onClick={() => remove(d)} disabled={busy === d.id} style={{ ...smallButton, color: '#b91c1c' }}>{busy === d.id ? '…' : 'Remove'}</button>}
          </div>
        ))}
      </div>
    </div>
  )
}

export default function SettingsPage() {
  const [school, setSchool] = useState<School | null>(null)
  const { currentTerm } = useTerms()

  useEffect(() => { api.getSchool().then(setSchool).catch(() => {}) }, [])

  if (!school) return <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', fontFamily: 'var(--font-body)', color: 'var(--text-muted)' }}>Loading…</div>

  return (
    <RoleGuard feature="settings">
    <div style={{ minHeight: '100vh', background: 'var(--cream)' }}>
      <div style={{ padding: 'clamp(16px,4vw,28px) clamp(16px,4vw,32px) clamp(14px,3vw,24px)', background: 'var(--surface)', borderBottom: '1px solid var(--border-soft)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 6 }}><div style={{ width: 24, height: 3, background: 'var(--gold)', borderRadius: 2 }} /><span style={{ fontFamily: 'var(--font-body)', fontSize: 10, letterSpacing: '0.12em', textTransform: 'uppercase', color: 'var(--gold)', fontWeight: 700 }}>Administration</span></div>
          <h1 style={{ fontFamily: 'var(--font-heading)', fontSize: 'clamp(20px,4vw,26px)', fontWeight: 700, color: 'var(--navy)', letterSpacing: '-0.02em' }}>Settings</h1>
          <p style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--text-secondary)', marginTop: 5 }}>School information, academic calendar, online fee payments and computers</p>
        </div>
        {currentTerm && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, background: 'var(--navy)', borderRadius: 10, padding: '10px 16px', border: '1px solid rgba(201,168,76,0.2)', flexShrink: 0 }}>
            <SchoolIcon size={14} color="#c9a84c" />
            <span style={{ fontFamily: 'var(--font-body)', fontSize: 12, color: 'var(--gold-light)', fontWeight: 600 }}>{currentTerm.label}</span>
          </div>
        )}
      </div>
      <div style={{ padding: 'clamp(12px,3vw,24px) clamp(16px,4vw,32px)', maxWidth: 680 }}>
        <SettingsForm school={school} onSaved={setSchool} />
        <CalendarSection />
        <OnlinePaymentsSection sectionStyle={sectionStyle} header={(icon, title, subtitle) => <SectionHeader icon={icon} title={title} subtitle={subtitle} />} />
        <ComputersSection />
        <UpdatesSection sectionStyle={sectionStyle} header={(icon, title, subtitle) => <SectionHeader icon={icon} title={title} subtitle={subtitle} />} />
      </div>
    </div>
    </RoleGuard>
  )
}
