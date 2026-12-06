'use client'
// Sign up a new school: creates the school on the platform (30-day trial),
// its first admin account, the current academic year and the GES subjects,
// then signs the admin in.
import Link from 'next/link'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuth } from '@/lib/auth-context'
import { ApiError } from '@/lib/api'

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    if (!schoolName || !schoolCode || !adminName || !email || !password) { setError('Please fill in all required fields.'); return }
    if (!/^[A-Z0-9]{2,12}$/.test(schoolCode)) { setError('The school code must be 2–12 letters or digits, e.g. ACS.'); return }
    if (password.length < 8) { setError('The password must be at least 8 characters.'); return }
    if (password !== confirm) { setError('The passwords do not match.'); return }
    setLoading(true)
    try {
      await signUp({
        school: { name: schoolName.trim(), code: schoolCode, phone: schoolPhone.trim() || undefined },
        admin: { name: adminName.trim(), email: email.trim(), password },
      })
      router.push('/dashboard')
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

  const inp: React.CSSProperties = { width:'100%', padding:'12px 15px', fontSize:14, background:'#fdf8f0', border:'2px solid #e2d9c8', borderRadius:9, outline:'none', fontFamily:'system-ui', color:'#2C0A0A', boxSizing:'border-box' }
  const lbl: React.CSSProperties = { display:'block', fontSize:13, fontWeight:600, color:'#2C0A0A', marginBottom:6 }
  const hint: React.CSSProperties = { fontWeight:400, color:'#999', fontSize:11 }

  return (
    <>
      <style>{`
        .setup-shell { min-height:100vh; display:flex; font-family:system-ui,sans-serif; background:#8B1A1A; }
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
            <Link href="/" style={{ display:'inline-block', marginTop:20, background:'rgba(255,255,255,0.08)', border:'1px solid rgba(255,255,255,0.15)', color:'rgba(243,232,232,0.8)', borderRadius:7, padding:'7px 16px', fontSize:12, textDecoration:'none' }}>
              ← Back
            </Link>
          </div>
        </div>

        <div className="setup-panel">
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
                <label style={lbl}>Password * <span style={hint}>(min. 8 characters)</span></label>
                <div style={{ position:'relative' }}>
                  <input type={showPass ? 'text' : 'password'} value={password} onChange={e => setPassword(e.target.value)} placeholder="••••••••" style={{ ...inp, paddingRight:46 }} />
                  <button type="button" onClick={() => setShowPass(p => !p)} style={{ position:'absolute', right:12, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', cursor:'pointer', color:'#B08080', fontSize:13 }}>{showPass ? '🙈' : '👁'}</button>
                </div>
              </div>
              <div>
                <label style={lbl}>Confirm Password *</label>
                <input type={showPass ? 'text' : 'password'} value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="••••••••" style={{ ...inp, borderColor: confirm && confirm !== password ? '#fca5a5' : '#e2d9c8' }} />
                {confirm && confirm !== password && <p style={{ color:'#dc2626', fontSize:11, marginTop:4 }}>Passwords do not match</p>}
              </div>

              <button type="submit" disabled={loading} style={{ width:'100%', padding:'14px', marginTop:4, background: loading ? '#94a3b8' : 'linear-gradient(135deg,#8B1A1A 0%,#B52424 100%)', color:'#fdf5e6', border:'none', borderRadius:10, fontSize:14, fontWeight:700, cursor: loading ? 'not-allowed' : 'pointer', fontFamily:'system-ui' }}>
                {loading ? 'Setting up your school…' : 'Create School & Start'}
              </button>
            </form>

            <p style={{ color:'#aaa', fontSize:12, marginTop:14, lineHeight:1.6 }}>
              Add teachers, accountants and other staff from <strong>Users</strong> after you sign in.
            </p>
          </div>
        </div>
      </div>
    </>
  )
}
