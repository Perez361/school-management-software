// The small part of Paystack's API the platform uses: checkouts (optionally
// split to a school's subaccount), looking payments up, listing them for
// reconciliation, subaccounts, refunds, and checking webhook signatures.
// https://paystack.com/docs/api/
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
  /** What we sent at checkout (purpose, schoolId, …); {} when absent. */
  metadata?: Record<string, unknown>
}

export interface CheckoutInput {
  email: string
  amountMinor: number
  currency: string
  reference: string
  /** Where Paystack sends the payer's browser after paying. */
  callbackUrl: string
  metadata: Record<string, unknown>
  /** Split the payment to this subaccount (ACCT_…): school fees go straight to the school. */
  subaccount?: string
  /** Who Paystack takes its fee from: 'account' (the platform) or 'subaccount' (the school). */
  bearer?: 'account' | 'subaccount'
  /** Pesewas the platform keeps from this payment, overriding the subaccount's percentage. */
  transactionCharge?: number
}

/** A bank or mobile money provider Paystack can settle to. */
export interface PaystackBank {
  name: string
  code: string
  /** 'mobile_money' for MoMo providers, 'ghipss' for Ghana banks. */
  type: string | null
}

export interface SubaccountInput {
  businessName: string
  bankCode: string
  accountNumber: string
  /** The platform's share of each payment, in percent (D13). */
  percentageCharge: number
  email?: string | null
  phone?: string | null
}

export interface PaystackSubaccount {
  subaccountCode: string
  /** Paystack's name for the bank (it answers with the name, not the code). */
  settlementBank: string | null
  accountName: string | null
  active: boolean
}

export interface PaystackRefund {
  id: string
  /** 'pending', 'processing', 'processed', 'failed', … */
  status: string
  amount: number
}

export interface Paystack {
  /** Starts a checkout and returns the Paystack page to open for the payer. */
  initialize(input: CheckoutInput): Promise<{ authorizationUrl: string }>
  /** The payment as Paystack has it, or null if Paystack does not know the reference. */
  verify(reference: string): Promise<PaystackTransaction | null>
  /** Payments made between two times (one page). */
  listTransactions(input: { from: Date; to: Date; page: number; perPage: number }): Promise<{ transactions: PaystackTransaction[]; pageCount: number }>
  /** Banks or mobile money providers schools can be paid to, in Ghana. */
  listBanks(kind: 'bank' | 'mobile_money'): Promise<PaystackBank[]>
  createSubaccount(input: SubaccountInput): Promise<PaystackSubaccount>
  updateSubaccount(code: string, input: SubaccountInput): Promise<PaystackSubaccount>
  /** Refunds a payment in full. `refundReference` is ours (8–64 letters, digits, - or _). */
  refund(reference: string, note: string, refundReference: string): Promise<PaystackRefund>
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
    metadata: readMetadata(data.metadata),
  }
}

/** Paystack returns metadata as an object, or sometimes as a JSON string. */
function readMetadata(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch { /* not JSON */ }
  }
  return {}
}

function toSubaccount(data: Record<string, unknown>): PaystackSubaccount {
  return {
    subaccountCode: String(data.subaccount_code),
    settlementBank: (data.settlement_bank as string | null | undefined) ?? null,
    accountName: (data.account_name as string | null | undefined) ?? null,
    active: data.active !== false,
  }
}

function subaccountBody(input: SubaccountInput) {
  return {
    business_name: input.businessName,
    description: `School fees for ${input.businessName}`,
    // The reference names the field bank_code; its examples send settlement_bank. Send both.
    bank_code: input.bankCode,
    settlement_bank: input.bankCode,
    account_number: input.accountNumber,
    // The share the main (platform) account receives from each payment.
    percentage_charge: input.percentageCharge,
    ...(input.email ? { primary_contact_email: input.email } : {}),
    ...(input.phone ? { primary_contact_phone: input.phone } : {}),
  }
}

export function paystackClient(secretKey: string, baseUrl = 'https://api.paystack.co'): Paystack {
  async function call<T>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) {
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
        ...(input.subaccount ? { subaccount: input.subaccount } : {}),
        ...(input.bearer ? { bearer: input.bearer } : {}),
        ...(input.transactionCharge !== undefined ? { transaction_charge: input.transactionCharge } : {}),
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

    async listTransactions({ from, to, page, perPage }) {
      const query = new URLSearchParams({ status: 'success', from: from.toISOString(), to: to.toISOString(), page: String(page), perPage: String(perPage) })
      const { status, json } = await call<Record<string, unknown>[]>('GET', `/transaction?${query}`)
      if (status !== 200 || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      const meta = (json as unknown as { meta?: { pageCount?: number } }).meta
      return { transactions: json.data.map(toTransaction), pageCount: Number(meta?.pageCount ?? 1) }
    },

    async listBanks(kind) {
      // Ghana: type=mobile_money lists MoMo providers, type=ghipss lists banks.
      const query = new URLSearchParams({ country: 'ghana', currency: 'GHS', perPage: '100', type: kind === 'mobile_money' ? 'mobile_money' : 'ghipss' })
      const { status, json } = await call<Record<string, unknown>[]>('GET', `/bank?${query}`)
      if (status !== 200 || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      return json.data
        .filter((b) => b.active !== false && b.is_deleted !== true)
        .map((b) => ({ name: String(b.name), code: String(b.code), type: (b.type as string | null | undefined) ?? null }))
    },

    async createSubaccount(input) {
      const { status, json } = await call<Record<string, unknown>>('POST', '/subaccount', subaccountBody(input))
      if (status !== 200 && status !== 201) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      if (!json?.status) throw new PaystackError(json?.message ?? 'Paystack refused the payout account')
      return toSubaccount(json.data)
    },

    async updateSubaccount(code, input) {
      const { status, json } = await call<Record<string, unknown>>('PUT', `/subaccount/${encodeURIComponent(code)}`, subaccountBody(input))
      if (status !== 200 || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      return toSubaccount(json.data)
    },

    async refund(reference, note, refundReference) {
      // Our own refund reference (8–64 chars) means a retried request can't refund twice.
      const { status, json } = await call<Record<string, unknown>>('POST', '/refund', { transaction: reference, merchant_note: note, reference: refundReference })
      if ((status !== 200 && status !== 201) || !json?.status) throw new PaystackError(json?.message ?? `Paystack answered ${status}`)
      return { id: String(json.data.id), status: String(json.data.status ?? 'pending'), amount: Number(json.data.amount ?? 0) }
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
