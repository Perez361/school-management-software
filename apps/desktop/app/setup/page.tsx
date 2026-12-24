'use client'
// Sign up a new school: creates the school on the platform (30-day trial),
// its first admin account, the current academic year and the GES subjects,
// signs the admin in, then shows what was set up and what to do next.
import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { ArrowLeft, CheckCircle2 } from 'lucide-react'
import { useAuth } from '@/lib/auth-context'
import { ApiError } from '@/lib/api'
import { useBilling } from '@/lib/billing'
import { formatDate } from '@/lib/format'
import { LIMITS } from '@sms/shared/people'
import { PasswordToggle } from '@/components/PasswordToggle'

export default function SetupPage() {
  const router = useRouter()
  const { signUp } = useAuth()

  const [schoolName, setSchoolName] = useState('')
  const [schoolCode, setSchoolCode] = useState('')
  const [schoolPhone, setSchoolPhone] = useState('')
  const [adminName, setAdminName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [created, setCreated] = useState<{ name: string; code: string } | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!schoolName || !schoolCode || !adminName || !email || !password) { setError('Please fill in all required fields.'); return }
    if (!/^[A-Z0-9]{2,12}$/.test(schoolCode)) { setError('The school code must be 2–12 letters or digits, e.g. ACS.'); return }
    if (password.length < LIMITS.password.min) { setError(`The password must be at least ${LIMITS.password.min} characters.`); return }
    if (password !== confirm) { setError('The passwords do not match.'); return }
    setLoading(true)
    try {
      const session = await signUp({
        school: { name: schoolName.trim(), code: schoolCode, phone: schoolPhone.trim() || undefined },
        admin: { name: adminName.trim(), email: email.trim(), password },
      })
      setCreated({ name: session.school.name, code: session.school.code })
    } catch (err: unknown) {
      if (err instanceof ApiError && err.code === 'validation' && Array.isArray(err.details)) {
        setError((err.details as { field: string; message: string }[]).map((d) => `${d.field}: ${d.message}`).join('. '))
      } else {
        setError(err instanceof Error ? err.message : 'Could not create the school.')
      }
    } finally {
      setLoading(false)
    }
  }

  const inp: React.CSSProperties = { width:'100%', padding:'12px 15px', fontSize:14, background:'#fdf8f0', border:'2px solid #e2d9c8', borderRadius:9, outline:'none', fontFamily: 'var(--font-body)', color:'#2C0A0A', boxSizing:'border-box' }
  const lbl: React.CSSProperties = { display:'block', fontSize:13, fontWeight:600, color:'#2C0A0A', marginBottom:6 }
  const hint: React.CSSProperties = { fontWeight:400, color:'#999', fontSize:11 }

  return (
    <>
      <style>{`
        .setup-shell { min-height:100vh; display:flex; font-family: var(--font-body); background:#8B1A1A; }
        .setup-brand { width:36%; background:linear-gradient(170deg,#4A0A0A 0%,#7A1515 40%,#5C1010 100%); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:clamp(32px,5vw,48px) clamp(24px,4vw,40px); position:relative; overflow:hidden; flex-shrink:0; }
        .setup-panel { flex:1; display:flex; align-items:center; justify-content:center; padding:clamp(24px,5vw,40px); background:#f5f0e8; overflow-y:auto; }
        .setup-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
        @media (max-width:768px) {
          .setup-shell { flex-direction:column; }
          .setup-brand { width:100%; min-height:160px; padding:24px 20px; }
          .setup-panel { padding:24px 20px 40px; align-items:flex-start; }
          .setup-grid { grid-template-columns:1fr; }
        }
      `}</style>

      <div className="setup-shell">
        <div className="setup-brand">
          {[180,260,340].map((d,i) => (
            <div key={i} style={{ position:'absolute', width:d, height:d, borderRadius:'50%', border:`1px solid rgba(201,168,76,${0.08-i*0.02})`, left:'50%', top:'50%', transform:'translate(-50%,-50%)' }} />
          ))}
          <div style={{ position:'relative', zIndex:2, textAlign:'center' }}>
            <div style={{ width:76, height:76, borderRadius:'50%', margin:'0 auto 18px', background:'rgba(201,168,76,0.12)', border:'1.5px solid rgba(201,168,76,0.3)', display:'flex', alignItems:'center', justifyContent:'center' }}>
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#c9a84c" strokeWidth="1.5" strokeLinecap="round">
                <path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>
              </svg>
            </div>
            <h2 style={{ color:'#f3e8e8', fontSize:'clamp(16px,3vw,20px)', fontWeight:700, margin:'0 0 8px' }}>Set up your school</h2>
            <p style={{ color:'rgba(243,232,232,0.7)', fontSize:12, margin:0, lineHeight:1.7, maxWidth:220 }}>
              Free for 30 days. Your records are kept online, so every computer in the school sees the same data.
            </p>
            {!created && (
              <Link href="/" style={{ display:'inline-flex', alignItems:'center', gap:6, marginTop:20, background:'rgba(255,255,255,0.08)', border:'1px solid rgba(255,255,255,0.15)', color:'rgba(243,232,232,0.8)', borderRadius:7, padding:'7px 16px', fontSize:12, textDecoration:'none' }}>
                <ArrowLeft size={14} /> Back
              </Link>
            )}
          </div>
        </div>

        <div className="setup-panel">
          {created ? <SchoolReady school={created} onContinue={() => router.push('/dashboard')} /> : (
          <div style={{ width:'100%', maxWidth:480 }}>
            <div style={{ marginBottom:24 }}>
              <h1 style={{ fontSize:'clamp(20px,4vw,26px)', fontWeight:700, color:'#2C0A0A', margin:'0 0 4px' }}>New school</h1>
              <p style={{ color:'#888', fontSize:13, margin:0 }}>
                Already set up? <Link href="/login/admin" style={{ color:'#8B1A1A', fontWeight:600 }}>Sign in instead</Link>
              </p>
            </div>

            <form onSubmit={handleSubmit} style={{ display:'flex', flexDirection:'column', gap:14 }}>
              {error && <div style={{ padding:'11px 15px', borderRadius:8, background:'#fef2f2', border:'1px solid #fecaca', color:'#dc2626', fontSize:13 }}>{error}</div>}

              <div><label style={lbl}>School Name *</label><input value={schoolName} onChange={e => setSchoolName(e.target.value)} placeholder="e.g. Ambassadors Christian School" style={inp} /></div>
              <div className="setup-grid">
                <div>
                  <label style={lbl}>School Code * <span style={hint}>(staff type it to sign in)</span></label>
                  <input value={schoolCode} onChange={e => setSchoolCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} placeholder="e.g. ACS" maxLength={12} style={inp} />
                </div>
                <div><label style={lbl}>School Phone</label><input value={schoolPhone} onChange={e => setSchoolPhone(e.target.value)} placeholder="+233 …" style={inp} /></div>
              </div>

              <div style={{ height:1, background:'#e2d9c8', margin:'4px 0' }} />
              <p style={{ color:'#666', fontSize:12, margin:0 }}>Your administrator account</p>

              <div className="setup-grid">
                <div><label style={lbl}>Your Full Name *</label><input value={adminName} onChange={e => setAdminName(e.target.value)} placeholder="e.g. John Mensah" style={inp} /></div>
                <div><label style={lbl}>Email Address *</label><input type="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@yourschool.com" style={inp} /></div>
              </div>
              <div>
                <label style={lbl}>Password * <span style={hint}>(min. {LIMITS.password.min} characters)</span></label>
                <div style={{ position:'relative' }}>
                  <input type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" style={{ ...inp, paddingRight:46 }} />
                  <PasswordToggle shown={showPass} onToggle={() => setShowPass(p => !p)} color="#B08080" />
                </div>
              </div>
              <div>
                <label style={lbl}>Confirm Password *</label>
                <input type={showPass ? 'text' : 'password'} value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="••••••••" style={{ ...inp, borderColor: confirm && confirm !== password ? '#fca5a5' : '#e2d9c8' }} />
                {confirm && confirm !== password && <p style={{ color:'#dc2626', fontSize:11, marginTop:4 }}>Passwords do not match</p>}
              </div>

              <button type="submit" disabled={loading} style={{ width:'100%', padding:'14px', marginTop:4, background: loading ? '#94a3b8' : 'linear-gradient(135deg,#8B1A1A 0%,#B52424 100%)', color:'#fdf5e6', border:'none', borderRadius:10, fontSize:14, fontWeight:700, cursor: loading ? 'not-allowed' : 'pointer', fontFamily: 'var(--font-body)' }}>
                {loading ? 'Setting up your school…' : 'Create School & Start'}
              </button>
            </form>

            <p style={{ color:'#aaa', fontSize:12, marginTop:14, lineHeight:1.6 }}>
              Add teachers, accountants and other staff from <strong>Users</strong> after you sign in.
            </p>
          </div>
          )}
        </div>
      </div>
    </>
  )
}

/** Shown once the school has been created: what was set up and what to do next. */
function SchoolReady({ school, onContinue }: { school: { name: string; code: string }; onContinue: () => void }) {
  const billing = useBilling()
  const step: React.CSSProperties = { display:'flex', gap:12, alignItems:'flex-start', fontSize:13, color:'#4a3a3a', lineHeight:1.6 }
  const num: React.CSSProperties = { width:22, height:22, borderRadius:'50%', background:'#8B1A1A', color:'#fdf5e6', fontSize:12, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, marginTop:1 }

  return (
    <div style={{ width:'100%', maxWidth:480 }} role="status">
      <CheckCircle2 size={44} color="#15803d" strokeWidth={1.8} style={{ marginBottom:14 }} />
      <h1 style={{ fontSize:'clamp(20px,4vw,26px)', fontWeight:700, color:'#2C0A0A', margin:'0 0 6px' }}>{school.name} is ready</h1>
      <p style={{ color:'#666', fontSize:14, margin:'0 0 22px', lineHeight:1.6 }}>
        {billing?.plan.isTrial && billing.endsAt
          ? <>Your free trial runs until <strong>{formatDate(billing.endsAt)}</strong>. You are signed in as the administrator.</>
          : <>Your 30-day free trial has started. You are signed in as the administrator.</>}
      </p>

      <div style={{ padding:'14px 16px', borderRadius:10, background:'#fffbeb', border:'1px solid #f5e1a4', marginBottom:22 }}>
        <div style={{ fontSize:12, color:'#78350f', marginBottom:4 }}>Your school code</div>
        <div style={{ fontSize:22, fontWeight:700, letterSpacing:'0.08em', color:'#2C0A0A' }}>{school.code}</div>
        <div style={{ fontSize:12, color:'#78350f', marginTop:4 }}>Staff type this code, their staff ID and their password to sign in.</div>
      </div>

      <div style={{ fontSize:13, fontWeight:700, color:'#2C0A0A', marginBottom:10 }}>What to do next</div>
      <div style={{ display:'flex', flexDirection:'column', gap:10, marginBottom:26 }}>
        <div style={step}><span style={num}>1</span><span>Check the school’s details and logo in <strong>Settings</strong>.</span></div>
        <div style={step}><span style={num}>2</span><span>Add your classes in <strong>Classes</strong>, then your students in <strong>Students</strong>.</span></div>
        <div style={step}><span style={num}>3</span><span>Give each teacher a login in <strong>Users</strong>.</span></div>
      </div>

      <button type="button" onClick={onContinue} style={{ width:'100%', padding:'14px', background:'linear-gradient(135deg,#8B1A1A 0%,#B52424 100%)', color:'#fdf5e6', border:'none', borderRadius:10, fontSize:14, fontWeight:700, cursor:'pointer', fontFamily: 'var(--font-body)' }}>
        Go to the dashboard
      </button>
    </div>
  )
}
