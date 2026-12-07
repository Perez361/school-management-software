// Cedi versions of money icons. lucide-react only has dollar-style money icons
// (its Receipt has a "$" inside), so these draw the cedi sign (₵) instead.
// They take the same props as lucide icons, so they drop in wherever one is used.
import type { LucideProps } from 'lucide-react'

function CediSvg({ size = 24, color = 'currentColor', strokeWidth = 2, absoluteStrokeWidth, children, ...rest }: LucideProps) {
  const width = absoluteStrokeWidth ? (Number(strokeWidth) * 24) / Number(size) : strokeWidth
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24"
      fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" {...rest}
    >
      {children}
    </svg>
  )
}

/** The cedi sign on its own: a C with a vertical stroke. */
export function CediSign(props: LucideProps) {
  return (
    <CediSvg {...props}>
      <path d="M16.5 6.6A7 7 0 1 0 16.5 17.4" />
      <path d="M12 3v18" />
    </CediSvg>
  )
}

/** A receipt with the cedi sign on it, for fees, invoices and payments. */
export function CediReceipt(props: LucideProps) {
  return (
    <CediSvg {...props}>
      <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
      <path d="M14.6 9.2A3.6 3.6 0 1 0 14.6 14.8" />
      <path d="M12 7.5v9" />
    </CediSvg>
  )
}
