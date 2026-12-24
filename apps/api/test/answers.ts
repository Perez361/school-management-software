// Checks what the server answers in tests against the one description that the
// desktop and the parents' app take their types from: every field in it is
// there, and nothing else. setUp() in helpers.ts runs it on every answer.
import { ADDED, ANSWERS, ERROR, SAVED } from '@sms/shared/answers'
import { z } from 'zod'

/** The description as the server must keep to it: no field too many, and those that came later always sent. */
function exact(schema: z.ZodType): z.ZodType {
  if (schema instanceof z.ZodObject) return z.strictObject(Object.fromEntries(Object.entries(schema.shape).map(([field, s]) => [field, exact(s as z.ZodType)])))
  if (schema instanceof z.ZodArray) return z.array(exact(schema.element as z.ZodType))
  if (schema instanceof z.ZodNullable) return exact(schema.unwrap() as z.ZodType).nullable()
  if (schema instanceof z.ZodOptional) return ADDED.has(schema) ? exact(schema.unwrap() as z.ZodType) : exact(schema.unwrap() as z.ZodType).optional()
  return schema
}

const routes = Object.entries(ANSWERS).map(([route, answer]) => {
  const [method, path] = route.split(' ')
  return {
    route, answer: typeof answer === 'string' ? answer : exact(answer), method,
    path: new RegExp(`^${path.replace(/:\w+/g, '[^/]+')}$`), params: path.split(':').length - 1,
  }
}).sort((a, b) => a.params - b.params) // /payments/duplicates before /payments/:id
const saved = Object.fromEntries(Object.entries(SAVED).map(([type, answer]) => [type, exact(answer)]))
const error = exact(ERROR)

export interface Answered {
  method: string
  url: string
  status: number
  contentType: string
  body: string
  /** The kinds of change that were sent to /sync/push, in order. */
  sent?: string[]
}

/** Throws if the answer is not as described. */
export function checkAnswer({ method, url, status, contentType, body, sent = [] }: Answered): void {
  const path = url.replace(/\?.*/, '').replace(/^\/v1(?=\/)/, '')
  const at = `${method} ${path}`
  const check = (schema: z.ZodType, value: unknown, what = at) => {
    const { error: wrong } = schema.safeParse(value)
    if (!wrong) return
    throw new Error(`The answer to ${what} is not as packages/shared/src/answers.ts describes it:\n${z.prettifyError(wrong)}`)
  }
  const found = routes.find((r) => r.method === method && r.path.test(path))
  if (status >= 400) {
    // A page the payer sees, or a health check, may say it differently.
    if (contentType.includes('json') && found?.answer !== 'page' && path !== '/health/ready') check(error, JSON.parse(body), `${at} (${status})`)
    return
  }
  if (!found) throw new Error(`Nothing describes the answer to ${at}. Add it to ANSWERS in packages/shared/src/answers.ts.`)
  if (found.answer === 'page') return
  if (found.answer === 'nothing') {
    if (status !== 204 || body !== '') throw new Error(`${at} should answer 204 with nothing in it, as packages/shared/src/answers.ts says, not ${status}: ${body.slice(0, 200)}`)
    return
  }
  const value = body === '' ? undefined : JSON.parse(body) as unknown
  check(found.answer as z.ZodType, value)
  if (path !== '/sync/push') return
  for (const [i, r] of (value as { results: { result?: unknown; replayed?: true }[] }).results.entries()) {
    if (r.result === undefined) continue
    const schema = saved[sent[i]]
    if (!schema) throw new Error(`Nothing describes what saving ${sent[i]} answers. Add it to SAVED in packages/shared/src/answers.ts.`)
    // Stored answers are kept without photos.
    const described = schema instanceof z.ZodObject && 'photoUrl' in schema.shape
    check(schema, r.replayed && described ? { photoUrl: null, ...(r.result as object) } : r.result, `saving ${sent[i]}`)
  }
}
