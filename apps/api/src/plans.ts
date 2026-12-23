/**
 * The plans schools can buy, and the free trial.
 *
 * To change prices or limits, edit this file and deploy the API: when the API
 * starts it writes these into the `plans` table, and the desktop app reads
 * them from there, so no desktop update is needed.
 *
 * - A plan with `priceGhs: null` is not offered.
 * - Removing a plan stops it being offered; schools already on it keep it
 *   until their paid period ends.
 * - A new price applies to the next period a school pays for.
 * - `interval` is how long one payment lasts: 'monthly', 'quarterly' (3 months),
 *   'termly' (4 months), 'biannually' (6 months) or 'annually'.
 * - `studentLimit: null` means no limit on active students.
 * - A seat is one active staff login (admin, teacher or accountant). Parents
 *   are free.
 */

export type BillingInterval = 'monthly' | 'quarterly' | 'termly' | 'biannually' | 'annually'

export interface PlanDefinition {
  code: string
  name: string
  priceGhs: number | null
  interval: BillingInterval
  seatLimit: number
  deviceLimit: number
  studentLimit: number | null
}

export const TRIAL = {
  days: 30,
  seatLimit: 10,
  deviceLimit: 3,
  studentLimit: null as number | null,
}

// TEST PRICES for trying Paystack test mode locally. Replace with the real
// prices (D10) before they go to Render.
export const PLANS: PlanDefinition[] = [
  { code: 'basic', name: 'Basic', priceGhs: 300, interval: 'termly', seatLimit: 5, deviceLimit: 2, studentLimit: 300 },
  { code: 'standard', name: 'Standard', priceGhs: 600, interval: 'termly', seatLimit: 15, deviceLimit: 4, studentLimit: 800 },
  { code: 'premium', name: 'Premium', priceGhs: 1200, interval: 'termly', seatLimit: 40, deviceLimit: 10, studentLimit: null },
]

/** How many months one payment of each interval covers. */
export const INTERVAL_MONTHS: Record<BillingInterval, number> = {
  monthly: 1,
  quarterly: 3,
  termly: 4,
  biannually: 6,
  annually: 12,
}
