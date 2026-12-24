/**
 * Pupils, parents and staff: what may be typed for them, and how names are
 * written. The desktop's forms check with these before saving, so a mistake is
 * shown at the field instead of being refused later, which for a change made
 * offline can be days later. The server holds everyone to the same limits.
 */

export const LIMITS = {
  name: { min: 2, max: 200 },
  phone: { max: 40 },
  /** A parent's phone is required: it is how the school reaches them. */
  parentPhone: { min: 5, max: 40 },
  address: { max: 500 },
  email: { max: 254 },
  jobTitle: { max: 100 },
  subject: { max: 100 },
  studentNo: { max: 40 },
  leavingNote: { max: 500 },
  password: { min: 8, max: 200 },
} as const

// ── Names ────────────────────────────────────────────────────────────────────

/**
 * A name with its capitals tidied: "kofi mensah" and "KOFI MENSAH" become "Kofi
 * Mensah". A name with both small letters and capitals was written that way on
 * purpose ("Kofi McCarthy", "Kwame Mensah II") and is left alone.
 */
export function tidyName(name: string): string {
  const typed = name.trim()
  if (typed !== typed.toLowerCase() && typed !== typed.toUpperCase()) return typed
  // \p{L} rather than \w, which takes ɔ, ɛ and é for the end of a word.
  return typed.toLowerCase().replace(/(^|[^\p{L}\p{M}\p{N}])(\p{L})/gu, (_, before: string, letter: string) => before + letter.toUpperCase())
}

// ── Staff ────────────────────────────────────────────────────────────────────

/** The roles the staff form offers. Someone may have another title; it is kept. */
export const JOB_TITLES = [
  { value: 'Teacher', label: 'Teacher' },
  { value: 'Admin', label: 'Admin' },
  { value: 'Headmaster', label: 'Headmaster / Headmistress' },
  { value: 'Bursar', label: 'Bursar' },
] as const

const OFFICE_ROLES: readonly string[] = ['Admin', 'Headmaster', 'Bursar']

/** Whether staff with this job title can have a subject and a class of their own. */
export const teaches = (jobTitle: string): boolean => !OFFICE_ROLES.includes(jobTitle)

/** What a class teacher who teaches everything has as their subject. */
export const ALL_SUBJECTS = 'All subjects'

// ── Leaving the school ───────────────────────────────────────────────────────

/** How a pupil can leave during the year. (Graduating is part of year-end promotion.) */
export const WAYS_TO_LEAVE = [
  { value: 'transferred', label: 'Transferred to another school' },
  { value: 'withdrawn', label: 'Withdrawn' },
] as const

/** How a pupil who isn't at the school any more is marked in lists. Null for one who is. */
export const leftMark = (status: string): string | null => (status === 'active' ? null : status === 'graduated' ? 'Graduated' : 'Left')

/** A student ID as it is kept: "acs/12 " -> "ACS/12". */
export const studentNumber = (typed: string): string => typed.trim().toUpperCase()

// ── Checking a form ──────────────────────────────────────────────────────────

/** A form as it is typed: every field is text, and an empty one means none. */
export interface PupilFields { name: string; gender: string; dateOfBirth: string; classId: string; parentId: string; phone: string; address: string; studentNo: string; admittedOn: string }
export interface ParentFields { name: string; phone: string; email: string; address: string }
export interface LeavingFields { status: string; leftOn: string; leavingNote: string }
export interface PasswordFields { current: string; next: string; again: string }
export interface StaffFields { name: string; jobTitle: string; subject: string; classId: string; phone: string; email: string }

/** What to tell the person, by field. Empty when the form can be saved. */
export type Problems<Fields> = Partial<Record<keyof Fields, string>>

// The server's own pattern for an email address (zod's), so both agree.
const EMAIL = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/

function checkText(what: string, typed: string, { min = 0, max }: { min?: number; max: number }): string | undefined {
  const length = typed.trim().length
  if (min > 0 && length === 0) return `Enter the ${what}`
  if (length < min) return `This ${what} is too short`
  if (length > max) return `This ${what} is too long`
}

const checkEmail = (typed: string): string | undefined =>
  checkText('email address', typed, LIMITS.email) ?? (typed.trim() === '' || EMAIL.test(typed.trim()) ? undefined : 'Enter an email address like name@example.com')

/** Whether it is YYYY-MM-DD and that day exists (2015-02-29 does not). */
function isDay(typed: string): boolean {
  const day = new Date(`${typed}T00:00:00Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(typed) && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(typed)
}

function checkBirthDate(typed: string, today: string): string | undefined {
  if (!isDay(typed)) return 'Enter the date of birth'
  if (typed > today) return 'This date has not happened yet'
  if (typed < '1900') return 'Check the year'
}

function checkAdmitted(typed: string, dateOfBirth: string, today: string): string | undefined {
  if (!isDay(typed)) return 'Enter the date they were admitted'
  if (typed > today) return 'This date has not happened yet'
  if (isDay(dateOfBirth) && typed < dateOfBirth) return 'This is before the date of birth'
}

function checkStudentNo(typed: string, { editing, heldBy }: { editing?: boolean; heldBy?: (studentNo: string) => string | undefined }): string | undefined {
  if (typed.trim() === '') return editing ? 'Enter the student ID' : undefined
  const holder = heldBy?.(studentNumber(typed))
  return checkText('student ID', typed, LIMITS.studentNo) ?? (holder && `${holder} has this ID already`)
}

function only<Fields>(problems: { [F in keyof Fields]?: string | undefined }): Problems<Fields> {
  return Object.fromEntries(Object.entries(problems).filter(([, message]) => message)) as Problems<Fields>
}

/**
 * `today` is YYYY-MM-DD. A new pupil without a student ID gets the next free
 * one; `heldBy` names who has an ID already, as far as this computer knows.
 */
export const checkPupil = (
  pupil: PupilFields, today: string, number: { editing?: boolean; heldBy?: (studentNo: string) => string | undefined } = {},
): Problems<PupilFields> => only<PupilFields>({
  name: checkText('full name', pupil.name, LIMITS.name),
  gender: pupil.gender === 'male' || pupil.gender === 'female' ? undefined : 'Choose the gender',
  dateOfBirth: checkBirthDate(pupil.dateOfBirth, today),
  classId: pupil.classId ? undefined : 'Choose the class',
  phone: checkText('phone number', pupil.phone, LIMITS.phone),
  address: checkText('address', pupil.address, LIMITS.address),
  studentNo: checkStudentNo(pupil.studentNo, number),
  admittedOn: checkAdmitted(pupil.admittedOn, pupil.dateOfBirth, today),
})

export const checkLeaving = (leaving: LeavingFields, today: string): Problems<LeavingFields> => only<LeavingFields>({
  status: WAYS_TO_LEAVE.some((w) => w.value === leaving.status) ? undefined : 'Choose how they left',
  leftOn: !isDay(leaving.leftOn) ? 'Enter the day they left' : leaving.leftOn > today ? 'This day has not happened yet' : undefined,
  leavingNote: checkText('note', leaving.leavingNote, LIMITS.leavingNote),
})

export const checkParent = (parent: ParentFields): Problems<ParentFields> => only<ParentFields>({
  name: checkText('full name', parent.name, LIMITS.name),
  phone: checkText('phone number', parent.phone, LIMITS.parentPhone),
  email: checkEmail(parent.email),
  address: checkText('address', parent.address, LIMITS.address),
})

export const checkStaff = (member: StaffFields): Problems<StaffFields> => only<StaffFields>({
  name: checkText('full name', member.name, LIMITS.name),
  jobTitle: member.jobTitle ? checkText('role', member.jobTitle, LIMITS.jobTitle) : 'Choose the role',
  phone: checkText('phone number', member.phone, LIMITS.phone),
  email: checkEmail(member.email),
})

/** Someone changing their own password. Spaces count: a password is kept exactly as it is typed. */
export const checkNewPassword = ({ current, next, again }: PasswordFields): Problems<PasswordFields> => only<PasswordFields>({
  current: current === '' ? 'Enter your current password' : undefined,
  next: next === '' ? 'Enter a new password'
    : next.length < LIMITS.password.min ? `Use at least ${LIMITS.password.min} characters`
    : next.length > LIMITS.password.max ? 'This password is too long'
    : next === current ? 'This is the password you have now' : undefined,
  again: again === '' ? 'Type the new password again' : again !== next ? 'This is not the same as the new password' : undefined,
})
