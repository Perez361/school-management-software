/**
 * Role-based access control.
 *
 * Roles:
 *   admin       — full access
 *   teacher     — academics: dashboard, students (view), CA scores, results, reports
 *   accountant  — finance: dashboard, students (view), billing, reports
 *
 * Features map 1-to-1 with sidebar routes and protected actions.
 */

export type AppRole = 'admin' | 'teacher' | 'accountant'

export type Feature =
  | 'dashboard'
  | 'students'        // view students list
  | 'students:write'  // add / edit / delete students
  | 'parents'
  | 'staff'
  | 'classes'
  | 'subjects'
  | 'ca-scores'
  | 'exam-records'
  | 'results'
  | 'attendance'
  | 'billing'
  | 'reports'
  | 'promotion'       // year-end promotion (admin only)
  | 'settings'
  | 'users'           // user management (admin only)
  | 'subscription'    // the school's plan and paying for it (admin only)
  | 'notices'         // notices to parents: PTA meetings, events, emergencies (admin only)

const PERMISSIONS: Record<AppRole, Feature[]> = {
  admin: [
    'dashboard', 'students', 'students:write',
    'parents', 'staff', 'classes', 'subjects',
    'ca-scores', 'exam-records', 'results', 'attendance', 'billing', 'reports',
    'promotion', 'settings', 'users', 'subscription', 'notices',
  ],
  teacher: [
    'dashboard', 'students',
    'ca-scores', 'exam-records', 'results', 'attendance', 'reports',
  ],
  accountant: [
    'dashboard', 'students',
    'billing', 'reports',
  ],
}

/**
 * Role names used by the online platform (database `users.role`) mapped to the
 * app roles above. `school_admin` is the platform's name for `admin`.
 */
const ROLE_ALIASES: Record<string, AppRole> = {
  school_admin: 'admin',
}

/** Maps any known role name to an AppRole, or null for roles with no app access. */
export function toAppRole(role: string | undefined | null): AppRole | null {
  if (!role) return null
  const lower = role.toLowerCase()
  const mapped = ROLE_ALIASES[lower] ?? lower
  return mapped in PERMISSIONS ? (mapped as AppRole) : null
}

/** Returns true if `role` is allowed to use `feature`. */
export function can(role: string | undefined | null, feature: Feature): boolean {
  const appRole = toAppRole(role)
  return appRole ? PERMISSIONS[appRole].includes(feature) : false
}

/** Everything `role` may use, for telling an app at sign-in. */
export function featuresOf(role: string | undefined | null): Feature[] {
  const appRole = toAppRole(role)
  return appRole ? [...PERMISSIONS[appRole]] : []
}

/** Nav items visible to a given role. */
export function allowedRoutes(role: string | undefined | null): Set<string> {
  const appRole = toAppRole(role)
  const features = appRole ? PERMISSIONS[appRole] : []
  const routeMap: Partial<Record<Feature, string>> = {
    dashboard:   '/dashboard',
    students:    '/students',
    parents:     '/parents',
    staff:       '/staff',
    classes:     '/classes',
    subjects:    '/subjects',
    'ca-scores':     '/ca-scores',
    'exam-records':  '/exam-records',
    results:         '/results',
    attendance:      '/attendance',
    billing:     '/billing',
    reports:     '/reports',
    promotion:   '/promotion',
    settings:    '/settings',
    users:       '/users',
    subscription: '/subscription',
    notices:     '/notices',
  }
  return new Set(features.map(f => routeMap[f]).filter(Boolean) as string[])
}
