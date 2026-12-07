export function toTitleCase(str: string): string {
  return str
    .trim()
    .toLowerCase()
    .replace(/\b\w/g, c => c.toUpperCase())
}

/** The text to show for a caught error. */
export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
