"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/lib/auth-context";
import { ApiError } from "@/lib/api";

export default function AdminLogin() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { loginWithEmail, logout } = useAuth();
  const [email, setEmail] = useState("");
  // Only needed when the same email is an admin at more than one school.
  const [schoolCode, setSchoolCode] = useState("");
  const [needsSchoolCode, setNeedsSchoolCode] = useState(false);
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [emailFocused, setEmailFocused] = useState(false);
  const [passFocused, setPassFocused] = useState(false);
  const justSetUp = searchParams.get("setup") === "1";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email || !password) { setError("Please fill in all fields."); return; }
    if (needsSchoolCode && !schoolCode.trim()) { setError("Enter your school code."); return; }
    setLoading(true); setError("");
    try {
      const { user } = await loginWithEmail(email.trim(), password, schoolCode.trim().toUpperCase() || undefined);
      if (user.role !== "school_admin") {
        await logout();
        throw new Error("This is not an admin account. Use Staff Login instead.");
      }
      router.push("/dashboard");
    } catch (e: unknown) {
      if (e instanceof ApiError && e.status === 400 && /school code/i.test(e.message)) setNeedsSchoolCode(true);
      setError(e instanceof Error ? e.message : "Could not sign in");
    } finally { setLoading(false); }
  }

  const inputStyle = (focused: boolean): React.CSSProperties => ({
    width: "100%", padding: "13px 16px", fontSize: 15,
    background: focused ? "#fff" : "var(--gold-pale)",
    border: focused ? "2px solid #2C0A0A" : "2px solid #e2d9c8",
    borderRadius: 10, outline: "none", fontFamily: "system-ui,sans-serif",
    color: "#2C0A0A", transition: "all 0.2s ease", boxSizing: "border-box",
  });

  return (
    <>
      <style>{`
        .admin-shell {
          min-height: 100vh;
          display: flex;
          font-family: system-ui, sans-serif;
          background: #8B1A1A;
        }
        .admin-brand {
          width: 38%;
          background: linear-gradient(170deg, #4A0A0A 0%, #7A1515 40%, #5C1010 100%);
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          padding: clamp(32px,5vw,48px) clamp(24px,4vw,40px);
          position: relative;
          overflow: hidden;
          flex-shrink: 0;
        }
        .admin-form-panel {
          flex: 1;
          display: flex;
          align-items: center;
          justify-content: center;
          padding: clamp(24px,5vw,40px);
          background: #f5f0e8;
        }
        .admin-form-inner {
          width: 100%;
          max-width: 420px;
        }
        @media (max-width: 768px) {
          .admin-shell { flex-direction: column; }
          .admin-brand {
            width: 100%;
            min-height: 180px;
            padding: 28px 24px;
          }
          .admin-brand-rings { display: none; }
          .admin-form-panel { padding: 28px 20px 40px; align-items: flex-start; }
          .admin-form-inner { max-width: 100%; }
          .admin-heading { font-size: clamp(24px, 7vw, 32px) !important; }
        }
      `}</style>

      <div className="admin-shell">

        {/* Brand strip */}
        <div className="admin-brand">
          {[200, 280, 360].map((d, i) => (
            <div key={i} className="admin-brand-rings" style={{
              position: "absolute", width: d, height: d, borderRadius: "50%",
              border: `1px solid rgba(201,168,76,${0.08 - i * 0.02})`,
              left: "50%", top: "50%", transform: "translate(-50%,-50%)",
            }} />
          ))}
          <div style={{ position: "relative", zIndex: 2, textAlign: "center" }}>
            <div style={{
              width: 72, height: 72, borderRadius: "50%", margin: "0 auto 20px",
              background: "rgba(201,168,76,0.1)", border: "1.5px solid #B08080",
              display: "flex", alignItems: "center", justifyContent: "center",
            }}>
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#ebe5d7" strokeWidth="1.5" strokeLinecap="round">
                <rect x="3" y="11" width="18" height="11" rx="2" />
                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                <circle cx="12" cy="16" r="1.5" fill="#ebe5d7" stroke="none" />
              </svg>
            </div>
            <h2 style={{ color: "#f3e8e8", fontSize: "clamp(18px,3vw,24px)", fontWeight: 700, margin: "0 0 8px" }}>Administrator</h2>
            <p style={{ color: "rgba(243,234,234,0.8)", fontSize: 13, margin: 0, lineHeight: 1.6 }}>
              Secure access for<br />school administration
            </p>
          </div>
        </div>

        {/* Form panel */}
        <div className="admin-form-panel">
          <div className="admin-form-inner">
            <Link href="/" style={{ display: "inline-flex", alignItems: "center", gap: 6, color: "#94a3b8", fontSize: 13, textDecoration: "none", marginBottom: 28 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M19 12H5M12 5l-7 7 7 7" />
              </svg>
              Back to portal
            </Link>

            <div style={{ marginBottom: 28 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <div style={{ width: 28, height: 3, background: "#c9a84c", borderRadius: 2 }} />
                <span style={{ color: "#c9a84c", fontSize: 11, letterSpacing: 3, textTransform: "uppercase", fontWeight: 600 }}>Admin Portal</span>
              </div>
              <h1 className="admin-heading" style={{ fontSize: 32, fontWeight: 700, color: "#2C0A0A", margin: 0, letterSpacing: "-0.02em" }}>
                Welcome back,<br />Administrator
              </h1>
            </div>

            <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
              {justSetUp && (
                <div style={{ padding: "12px 16px", borderRadius: 8, background: "#f0fdf4", border: "1px solid #bbf7d0", color: "#15803d", fontSize: 13, fontWeight: 600 }}>
                  ✓ Your school is set up. Sign in to get started.
                </div>
              )}
              {error && (
                <div style={{ padding: "12px 16px", borderRadius: 8, background: "#fef2f2", border: "1px solid #fecaca", color: "#dc2626", fontSize: 13 }}>
                  {error}
                </div>
              )}

              <div>
                <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: "#2C0A0A", marginBottom: 7 }}>Email Address</label>
                <input
                  type="email" value={email} placeholder="admin@school.com"
                  onChange={e => setEmail(e.target.value)}
                  onFocus={() => setEmailFocused(true)} onBlur={() => setEmailFocused(false)}
                  style={inputStyle(emailFocused)}
                />
              </div>

              {needsSchoolCode && (
                <div>
                  <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: "#2C0A0A", marginBottom: 7 }}>School Code</label>
                  <input
                    value={schoolCode} placeholder="e.g. ACS" autoCapitalize="characters"
                    onChange={e => setSchoolCode(e.target.value.toUpperCase())}
                    style={inputStyle(false)}
                  />
                </div>
              )}

              <div>
                <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: "#2C0A0A", marginBottom: 7 }}>Password</label>
                <div style={{ position: "relative" }}>
                  <input
                    type={showPass ? "text" : "password"} value={password} placeholder="••••••••••"
                    onChange={e => setPassword(e.target.value)}
                    onFocus={() => setPassFocused(true)} onBlur={() => setPassFocused(false)}
                    style={{ ...inputStyle(passFocused), paddingRight: 48 }}
                  />
                  <button type="button" onClick={() => setShowPass(p => !p)} style={{
                    position: "absolute", right: 14, top: "50%", transform: "translateY(-50%)",
                    background: "none", border: "none", cursor: "pointer", padding: 4, color: "#B08080",
                  }}>
                    {showPass ? "🙈" : "👁"}
                  </button>
                </div>
              </div>

              <button type="submit" disabled={loading} style={{
                width: "100%", padding: "15px", marginTop: 4,
                background: loading ? "#64748b" : "linear-gradient(135deg, #8B1A1A 0%, #B52424 100%)",
                color: "var(--gold-pale)", border: "none", borderRadius: 10, fontSize: 15,
                fontWeight: 700, cursor: loading ? "not-allowed" : "pointer", fontFamily: "system-ui,sans-serif",
              }}>
                {loading ? "Signing in…" : "Sign in as Administrator"}
              </button>
            </form>
          </div>
        </div>
      </div>
    </>
  );
}
