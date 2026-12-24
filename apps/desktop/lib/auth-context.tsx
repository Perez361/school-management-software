'use client'
/**
 * lib/auth-context.tsx: who is signed in.
 *
 * On startup it resumes the saved session (refresh token in the OS credential
 * store). If the session ends (signed out elsewhere, account disabled,
 * computer removed), `user` becomes null and the app returns to sign-in.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { can as canFeature, type Feature } from '@sms/shared/permissions'
import {
  changeMyPassword, currentSession, onSessionChange, refreshSession, signInWithEmail, signInWithStaffId, signOut, signUpSchool,
  type Session, type SessionSchool, type SessionUser, type SignUpInput,
} from './http'

interface AuthContextValue {
  user: SessionUser | null
  school: SessionSchool | null
  loading: boolean
  loginWithEmail: (email: string, password: string, schoolCode?: string, replaceDeviceId?: string) => Promise<Session>
  loginWithStaffId: (schoolCode: string, staffNo: string, password: string, replaceDeviceId?: string) => Promise<Session>
  signUp: (input: SignUpInput) => Promise<Session>
  /** This computer stays signed in; the others are signed out. */
  changePassword: (current: string, next: string) => Promise<Session>
  logout: () => Promise<void>
  can: (feature: Feature) => boolean
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(currentSession())
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const stop = onSessionChange(setSession)
    refreshSession().catch(() => false).finally(() => setLoading(false))
    return () => { stop() }
  }, [])

  const can = useCallback((feature: Feature) => canFeature(session?.user.role, feature), [session])

  return (
    <AuthContext.Provider value={{
      user: session?.user ?? null,
      school: session?.school ?? null,
      loading,
      loginWithEmail: signInWithEmail,
      loginWithStaffId: signInWithStaffId,
      signUp: signUpSchool,
      changePassword: changeMyPassword,
      logout: signOut,
      can,
    }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
