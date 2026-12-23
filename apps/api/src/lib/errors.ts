import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify'
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod'

/**
 * Every error response has this shape:
 *   { "error": { "code": "not_found", "message": "Student not found", "details"?: … } }
 */
export type ErrorCode =
  | 'bad_request'
  | 'validation'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'subscription_inactive'  // the school's subscription has lapsed (read-only or locked)
  | 'plan_limit'             // the school's plan has no room (staff logins, computers, students)
  | 'unavailable'
  | 'rate_limited'
  | 'internal'

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  validation: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  subscription_inactive: 402,
  plan_limit: 403,
  unavailable: 503,
  rate_limited: 429,
  internal: 500,
}

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
  get status() {
    return STATUS[this.code]
  }
}

export const notFound = (what: string) => new AppError('not_found', `${what} not found`)
export const forbidden = (message = 'You do not have access to this') => new AppError('forbidden', message)
export const unauthorized = (message = 'Sign in required') => new AppError('unauthorized', message)
export const conflict = (message: string, details?: unknown) => new AppError('conflict', message, details)
export const badRequest = (message: string, details?: unknown) => new AppError('bad_request', message, details)
export const planLimit = (message: string, details?: unknown) => new AppError('plan_limit', message, details)

/** Friendly messages for unique indexes, by index/constraint name. */
const UNIQUE_MESSAGES: Record<string, string> = {
  schools_code_key: 'That school code is already taken',
  users_email_unique: 'A user with that email already exists',
  users_parent_phone_unique: 'A parent account with that phone number already exists',
  classes_name_unique: 'A class with that name already exists',
  subjects_name_unique: 'A subject with that name already exists',
  subjects_code_unique: 'A subject with that code already exists',
  staff_no_unique: 'A staff member with that staff ID already exists',
  staff_user_unique: 'That login is already linked to another staff member',
  students_no_unique: 'A student with that student ID already exists',
  academic_years_name_unique: 'That academic year already exists',
  terms_sequence_unique: 'That term already exists in this academic year',
  terms_one_current: 'Another term is already marked as current',
  class_subjects_unique: 'That subject is already assigned to the class',
  results_unique: 'A result for that student, subject and term already exists',
  attendance_unique: 'Attendance for that student and date already exists',
  student_invoices_no_unique: 'An invoice with that number already exists',
  payments_receipt_unique: 'A payment with that receipt number already exists',
}

interface PgError {
  code?: string
  constraint?: string
  detail?: string
  message: string
}

function fromPostgres(err: PgError): AppError | null {
  switch (err.code) {
    case '23505':
      return conflict(UNIQUE_MESSAGES[err.constraint ?? ''] ?? 'That record already exists', {
        constraint: err.constraint,
      })
    case '23503':
      return conflict('This refers to a record that does not exist, or the record is still in use', {
        constraint: err.constraint,
      })
    case '23514':
    case '23502':
    case '22P02':
    case '22007':
    case '22008':
      return badRequest('Some values are not valid', { constraint: err.constraint })
    case '42501':
      return forbidden()
    case 'P0001':
      // Raised by our own triggers (e.g. "school_id cannot be changed").
      return badRequest(err.message)
    default:
      // Class 22: a value the database can't hold (too large, unreadable text …).
      return err.code?.length === 5 && err.code.startsWith('22') ? badRequest('Some values are not valid') : null
  }
}

/** The reason a request can't be carried out as asked, or null if the server itself went wrong. */
export const asRefusal = (error: unknown): AppError | null =>
  error instanceof AppError ? error : fromPostgres(error as PgError)

export function errorHandler(error: FastifyError | AppError | Error, request: FastifyRequest, reply: FastifyReply) {
  if (hasZodFastifySchemaValidationErrors(error)) {
    return reply.status(400).send({
      error: {
        code: 'validation',
        message: 'Some fields are missing or not valid',
        details: error.validation.map((v) => ({
          field: v.instancePath.replace(/^\//, '').replace(/\//g, '.'),
          message: v.message,
        })),
      },
    })
  }

  const appError = asRefusal(error)
  if (appError) {
    return reply.status(appError.status).send({
      error: { code: appError.code, message: appError.message, ...(appError.details ? { details: appError.details } : {}) },
    })
  }

  const statusCode = (error as FastifyError).statusCode
  if (statusCode === 429) {
    return reply.status(429).send({ error: { code: 'rate_limited', message: 'Too many attempts, please wait and try again' } })
  }
  if (statusCode && statusCode >= 400 && statusCode < 500) {
    return reply.status(statusCode).send({ error: { code: 'bad_request', message: error.message } })
  }

  request.log.error({ err: error }, 'unhandled error')
  return reply.status(500).send({ error: { code: 'internal', message: 'Something went wrong' } })
}
