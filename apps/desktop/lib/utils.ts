export { tidyName } from '@sms/shared/people'

/** The text to show for a caught error. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
