/**
 * The owner's morning questions, as pure functions over rows the server loads:
 * what's on today, what's waiting on the client, what's over hours, and the
 * nudges. Money aging reuses agingReport() from lib/invoice.ts. Nothing here
 * reads a clock: every function takes `today` (YYYY-MM-DD) or `now`.
 */
import { daysPastDue } from './invoice'
import { actualMinutesByPhase, hoursToMinutes, variance, type EntryTiming } from './phase'

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

/** YYYY-MM-DD plus n days (UTC calendar arithmetic, no zone drift). */
export function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n))
  return d.toISOString().slice(0, 10)
}

/** The Monday on or before `day`. */
export function weekStart(day: string): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)))
  const dow = (d.getUTCDay() + 6) % 7 // Monday = 0
  return addDays(day, -dow)
}

/** Seven YYYY-MM-DD strings starting at `start`. */
export function weekDays(start: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addDays(start, i))
}

/** Whole days from an ISO timestamp's UTC date to `today`, never negative. */
export function daysSince(iso: string, today: string): number {
  return Math.max(0, daysPastDue(iso.slice(0, 10), today))
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export interface ScheduledPhase {
  id: string
  name: string
  status: string
  projectId: string
  projectTitle: string
  scheduledDate: string | null
  scheduledEndDate: string | null
  assignees: { id: string; name: string }[]
}

/** Is the phase on the schedule for `day`? A phase with no end date is one day. */
export function coversDay(p: Pick<ScheduledPhase, 'scheduledDate' | 'scheduledEndDate'>, day: string): boolean {
  if (!p.scheduledDate) return false
  const end = p.scheduledEndDate ?? p.scheduledDate
  return p.scheduledDate <= day && day <= end
}

/** Phases on each day of the week starting `start`, in input order. */
export function weekSchedule(phases: ScheduledPhase[], start: string): { day: string; phases: ScheduledPhase[] }[] {
  return weekDays(start).map((day) => ({ day, phases: phases.filter((p) => coversDay(p, day)) }))
}

/** What's on today: scheduled phases covering today that are not finished. */
export function onToday(phases: ScheduledPhase[], today: string): ScheduledPhase[] {
  return phases.filter((p) => p.status !== 'complete' && coversDay(p, today))
}

// ---------------------------------------------------------------------------
// Waiting on the client
// ---------------------------------------------------------------------------

export interface IssuedDoc {
  kind: 'estimate' | 'change_order'
  id: string
  label: string
  projectId: string
  projectTitle: string
  clientName: string | null
  issuedAt: string
  totalCents: number
}

export interface WaitingItem extends IssuedDoc {
  daysWaiting: number
  href: string
}

export function docHref(kind: IssuedDoc['kind'], id: string): string {
  return kind === 'estimate' ? `/estimates/${id}` : `/change-orders/${id}`
}

/** Issued, unsigned documents, longest-waiting first. */
export function waitingOnClient(docs: IssuedDoc[], today: string): WaitingItem[] {
  return docs
    .map((d) => ({ ...d, daysWaiting: daysSince(d.issuedAt, today), href: docHref(d.kind, d.id) }))
    .sort((a, b) => b.daysWaiting - a.daysWaiting || a.label.localeCompare(b.label))
}

// ---------------------------------------------------------------------------
// Over hours
// ---------------------------------------------------------------------------

export interface PhaseHours {
  id: string
  name: string
  projectId: string
  projectTitle: string
  estimatedHours: number | string | null
}

export interface OverHoursItem {
  phaseId: string
  phaseName: string
  projectId: string
  projectTitle: string
  estimatedMinutes: number
  actualMinutes: number
  overMinutes: number
  varianceBp: number | null
}

/**
 * Phases whose logged time is past their estimate (beyond the ±5% "on estimate"
 * band that the phase board uses), worst first. Phases with no estimate are
 * never "over" — there is nothing to be over.
 */
export function overHours(phases: PhaseHours[], entries: EntryTiming[], now: Date): OverHoursItem[] {
  const actual = actualMinutesByPhase(entries, now)
  const out: OverHoursItem[] = []
  for (const p of phases) {
    const v = variance(hoursToMinutes(p.estimatedHours), actual.get(p.id) ?? 0)
    if (v.state !== 'over' || v.estimatedMinutes === null || v.varianceMinutes === null) continue
    out.push({
      phaseId: p.id,
      phaseName: p.name,
      projectId: p.projectId,
      projectTitle: p.projectTitle,
      estimatedMinutes: v.estimatedMinutes,
      actualMinutes: v.actualMinutes,
      overMinutes: v.varianceMinutes,
      varianceBp: v.varianceBp,
    })
  }
  return out.sort((a, b) => b.overMinutes - a.overMinutes)
}

// ---------------------------------------------------------------------------
// Nudges — from real state, never from a timer of their own
// ---------------------------------------------------------------------------

export const UNVIEWED_ESTIMATE_DAYS = 7

export type NudgeKind = 'estimate_unviewed' | 'change_order_unsigned_work' | 'invoice_past_due'

export interface Nudge {
  kind: NudgeKind
  key: string
  title: string
  detail: string
  /** The one action that resolves it. */
  actionLabel: string
  href: string
}

export interface NudgeInput {
  estimates: Array<{
    id: string
    label: string
    projectTitle: string
    clientName: string | null
    issuedAt: string
    /** Times any share link to this estimate's documents was opened. */
    views: number
  }>
  changeOrders: Array<{
    id: string
    number: number
    title: string
    projectId: string
    projectTitle: string
    issuedAt: string
  }>
  /** Time entries on projects with an issued change order. */
  entries: Array<{ projectId: string; startedAt: string; endedAt: string | null }>
  invoices: Array<{
    id: string
    numberText: string | null
    clientName: string | null
    dueDate: string
    balanceCents: number
    status: string
    kind: string
  }>
}

export function computeNudges(input: NudgeInput, today: string, formatCents: (c: number) => string): Nudge[] {
  const out: Nudge[] = []

  for (const e of input.estimates) {
    const days = daysSince(e.issuedAt, today)
    if (e.views > 0 || days < UNVIEWED_ESTIMATE_DAYS) continue
    out.push({
      kind: 'estimate_unviewed',
      key: `estimate_unviewed:${e.id}`,
      title: `${e.label} hasn't been opened`,
      detail: `Sent to ${e.clientName ?? 'the client'} ${days} days ago for ${e.projectTitle}, and the link was never viewed.`,
      actionLabel: 'Resend the link',
      href: `/estimates/${e.id}`,
    })
  }

  for (const co of input.changeOrders) {
    // Work logged on the job after the change order went out, or a timer running now.
    const working = input.entries.some(
      (t) => t.projectId === co.projectId && (t.endedAt === null || t.startedAt >= co.issuedAt),
    )
    if (!working) continue
    out.push({
      kind: 'change_order_unsigned_work',
      key: `change_order_unsigned_work:${co.id}`,
      title: `Change Order #${co.number} is unsigned and work is going on`,
      detail: `${co.title} on ${co.projectTitle} — hours are being logged before the client approved it.`,
      actionLabel: 'Get it signed',
      href: `/change-orders/${co.id}`,
    })
  }

  for (const inv of input.invoices) {
    if (!['issued', 'partially_paid'].includes(inv.status) || inv.kind === 'credit_note') continue
    if (inv.balanceCents <= 0) continue
    const late = daysPastDue(inv.dueDate, today)
    if (late <= 0) continue
    out.push({
      kind: 'invoice_past_due',
      key: `invoice_past_due:${inv.id}`,
      title: `${inv.numberText ?? 'An invoice'} is ${late} day${late === 1 ? '' : 's'} past due`,
      detail: `${inv.clientName ?? 'The client'} owes ${formatCents(inv.balanceCents)}.`,
      actionLabel: 'Send a reminder',
      href: `/invoices/${inv.id}`,
    })
  }

  return out
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

/**
 * A search term safe to put inside a PostgREST `or=(...ilike...)` filter: no
 * wildcards of the user's own, no commas or parentheses that would break the
 * filter syntax. Returns null for anything too short to search.
 */
export function searchTerm(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const t = raw
    .replace(/[%_*,()\\"'.:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
  return t.length >= 2 ? t : null
}
