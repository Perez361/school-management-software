// What an online school-fee payment costs, and who gets what (decided 2026-12-07).
//
//   D13: the platform keeps 1.5% of the amount paid toward the invoice.
//   D14: the parent pays Paystack's fee on top, so the invoice is paid in full.
//
// Paystack Ghana charges 1.95% on local card and mobile money payments. To pass
// it on, Paystack's own formula grosses the price up: price / (1 - fee) + 0.01.
// The school's subaccount bears Paystack's fee (bearer 'subaccount') and the
// platform's share is sent as a flat transaction_charge, so the school receives
// exactly the invoice amount minus the platform's 1.5%.

export const FEE_PRICING = {
  /** The platform's share of each online fee payment, in percent (D13). */
  commissionPercent: 1.5,
  /** Paystack's fee on local Ghana payments, in percent. Check paystack.com/gh/pricing if it changes. */
  paystackPercent: 1.95,
} as const

export interface OnlineFeePrice {
  /** Paid toward the invoice. */
  amountMinor: number
  /** Paystack's fee, added on top for the parent. */
  feeMinor: number
  /** The platform's share, taken from the school's side. */
  commissionMinor: number
  /** What the parent pays: amount + fee. */
  chargedMinor: number
}

/** All amounts in pesewas. */
export function priceOnlineFeePayment(amountMinor: number, pricing: { commissionPercent: number; paystackPercent: number } = FEE_PRICING): OnlineFeePrice {
  const chargedMinor = Math.ceil(amountMinor / (1 - pricing.paystackPercent / 100)) + 1
  return {
    amountMinor,
    feeMinor: chargedMinor - amountMinor,
    commissionMinor: Math.round((amountMinor * pricing.commissionPercent) / 100),
    chargedMinor,
  }
}
