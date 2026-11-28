/**
 * Deterministic date formatting, with no dependency on pdf-lib or anything else
 * heavy — this is imported by both the PDF renderer and a public, SSR-rendered
 * page, and the latter must not pull a PDF-generation library into its bundle
 * just to print a date (see DECISIONS.md).
 */

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

/**
 * Format an ISO timestamp as "September 17, 2026", in UTC.
 *
 * UTC rather than a local zone is a deliberate trade: a document rendered in two
 * places must read the same, and `toLocaleDateString` would make the printed date
 * a property of the server's zone and ICU build. The cost is that an estimate
 * issued late evening US-time carries the following UTC date; the frozen
 * `issued_at` remains the authoritative instant either way.
 */
export function formatDateStable(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`Not a date: ${iso}`)
  }
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n)
}

/** "2026-11-28 19:03:22" in UTC, from an instant — no Intl, no host zone. */
function formatIsoParts(date: Date): string {
  return (
    `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())} ` +
    `${pad2(date.getUTCHours())}:${pad2(date.getUTCMinutes())}:${pad2(date.getUTCSeconds())}`
  )
}

/** "+05:30" / "-05:00" for an offset in minutes east of UTC. */
export function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes < 0 ? '-' : '+'
  const abs = Math.abs(offsetMinutes)
  return `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

/**
 * Format a signing instant for the audit certificate (C11):
 *
 *   "2026-11-28 19:03:22 UTC"
 *   "2026-11-28 14:03:22 UTC-05:00 (America/New_York)"
 *
 * The local line is computed by arithmetic from the offset the signer's browser
 * reported, not through Intl's zone database, so the certificate renders to the
 * same bytes on any server — the signed copy is re-renderable and its hash must
 * not depend on the host's ICU build.
 */
export function formatSigningInstant(
  iso: string,
  offsetMinutes: number | null,
  timeZone: string | null,
): { utc: string; local: string | null } {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) {
    throw new TypeError(`Not a date: ${iso}`)
  }
  const utc = `${formatIsoParts(date)} UTC`
  if (offsetMinutes === null || !Number.isInteger(offsetMinutes)) return { utc, local: null }

  const local = new Date(date.getTime() + offsetMinutes * 60_000)
  const zone = timeZone ? ` (${timeZone})` : ''
  return { utc, local: `${formatIsoParts(local)} UTC${formatUtcOffset(offsetMinutes)}${zone}` }
}
