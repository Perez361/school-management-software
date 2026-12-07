// The small part of Paystack's API the platform uses: start a checkout, look a
// payment up, and check that a webhook really came from Paystack.
// https://paystack.com/docs/api/transaction/
import { createHmac, timingSafeEqual } from 'node:crypto'

/** A payment as Paystack reports it. */
export interface PaystackTransaction {
  reference: string
  /** 'success', 'failed', 'abandoned', 'ongoing', 'pending', 'reversed', … */
  status: string
  /** In the currency's smallest unit (pesewas for GHS). */
  amount: number
  currency: string
  /** 'mobile_money', 'card', 'bank', … */
  channel: string | null
  paidAt: Date | null
}

export interface CheckoutInput {
  email: string
  amountMinor: number
  currency: string
  reference: string
  /** Where Paystack sends the payer's browser after paying. */
  callbackUrl: string
  metadata: Record<string, unknown>
}

export interface Paystack {
  /** Starts a checkout and returns the Paystack page to open for the payer. */
  initialize(input: CheckoutInput): Promise<{ authorizationUrl: string }>
  /** The payment as Paystack has it, or null if Paystack does not know the reference. */
  verify(reference: string): Promise<PaystackTransaction | null>
}

export class PaystackError extends Error {}

interface Envelope<T> {
  status: boolean
  message: string
  data: T
}

/** Reads a Paystack transaction object (API response or webhook `data`). */
export function toTransaction(data: Record<string, unknown>): PaystackTransaction {
  const paidAt = (data.paid_at ?? data.paidAt) as string | null | undefined
  return {
    reference: String(data.reference),
    status: String(data.status),
    amount: Number(data.amount),
    currency: String(data.currency ?? 'GHS'),
    channel: (data.channel as string | null | undefined) ?? null,
    paidAt: paidAt ? new Date(paidAt) : null,
  }
}

export function paystackClient(secretKey: string, baseUrl = 'https://api.paystack.co'): Paystack {
  async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown) {
    let res: Response
    try {
      res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      })
    } catch (err) {
      throw new PaystackError(`Could not reach Paystack: ${(err as Error).message}`)
    }
    const json = (await res.json().catch(() => null)) as Envelope<T> | null
    return { status: res.status, json }
  }

  return {
    async initialize(input) {
      const { status, json } = await call<{ authorization_url: string }>('POST', '/transaction/initialize', {
        email: input.email,
        amount: input.amountMinor,
        currency: input.currency,
        reference: input.reference,
        callback_url: input.callbackUrl,
        metadata: input.metadata,
      })
      if (status !== 200 || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      return { authorizationUrl: json.data.authorization_url }
    },

    async verify(reference) {
      const { status, json } = await call<Record<string, unknown>>('GET', `/transaction/verify/${encodeURIComponent(reference)}`)
      if (status === 404 || (json && !json.status && /not found/i.test(json.message))) return null
      if (status !== 200 || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      return toTransaction(json.data)
    },
  }
}

/**
 * Paystack signs every webhook body with the account's secret key
 * (HMAC-SHA512, hex, in the x-paystack-signature header).
 */
export function validPaystackSignature(rawBody: Buffer, signature: string | string[] | undefined, secretKey: string): boolean {
  if (typeof signature !== 'string' || !/^[0-9a-f]+$/i.test(signature)) return false
  const expected = createHmac('sha512', secretKey).update(rawBody).digest()
  const given = Buffer.from(signature, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
