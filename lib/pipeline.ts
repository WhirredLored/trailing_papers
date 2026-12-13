/**
 * The project pipeline: which status a project may move to next, and why not.
 *
 * This is the ONLY place the transition rules live in TypeScript. The database
 * enforces the same table in `project_status_allowed()` (migration
 * 20261213000000_workflow.sql), and lib/pipeline-db.test.ts checks every pair of
 * statuses against it for several sets of facts, so the board can never offer a
 * move the database would refuse, or hide one it would allow.
 */

export const PIPELINE = [
  'lead',
  'estimating',
  'approved',
  'scheduled',
  'in_progress',
  'complete',
  'closed',
] as const

export type ProjectStatus = (typeof PIPELINE)[number] | 'lost'
export const ALL_STATUSES: ProjectStatus[] = [...PIPELINE, 'lost']

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  lead: 'Lead',
  estimating: 'Estimating',
  approved: 'Approved',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  complete: 'Complete',
  closed: 'Closed',
  lost: 'Lost',
}

/** What the database knows about a project that decides its legal moves. */
export interface TransitionFacts {
  /** A non-deleted estimate in status 'approved' (a client signed it). */
  hasApprovedEstimate: boolean
  /** At least one live phase has a scheduled date. */
  hasScheduledPhase: boolean
  /** At least one live phase is not complete. */
  hasOpenPhase: boolean
  /** Someone has a timer running on this project. */
  hasRunningTimer: boolean
  /** A change order is issued and waiting for the client's signature. */
  hasUnsignedChangeOrder: boolean
  /** Sum of balances on issued / partially paid invoices, in cents. */
  openBalanceCents: number
}

export type Verdict = { ok: true } | { ok: false; reason: string }

const OK: Verdict = { ok: true }
const no = (reason: string): Verdict => ({ ok: false, reason })

type Rule = (f: TransitionFacts) => Verdict

/**
 * from → to → rule. A pair that is absent is never legal. Keep this a plain table:
 * the SQL mirror is written from it line for line.
 */
const RULES: Record<ProjectStatus, Partial<Record<ProjectStatus, Rule>>> = {
  lead: {
    estimating: () => OK,
    approved: (f) => (f.hasApprovedEstimate ? OK : no('Needs a signed estimate.')),
    lost: () => OK,
  },
  estimating: {
    lead: () => OK,
    approved: (f) => (f.hasApprovedEstimate ? OK : no('Needs a signed estimate.')),
    lost: () => OK,
  },
  approved: {
    scheduled: (f) => (f.hasScheduledPhase ? OK : no('Put at least one phase on the schedule.')),
    in_progress: () => OK,
  },
  scheduled: {
    approved: () => OK,
    in_progress: () => OK,
  },
  in_progress: {
    complete: (f) =>
      f.hasRunningTimer
        ? no('A timer is still running.')
        : f.hasOpenPhase
          ? no('Every phase must be complete.')
          : OK,
  },
  complete: {
    in_progress: () => OK,
    closed: (f) =>
      f.openBalanceCents > 0
        ? no('An invoice still has a balance.')
        : f.hasUnsignedChangeOrder
          ? no('A change order is still waiting for a signature.')
          : OK,
  },
  closed: {},
  lost: {
    lead: () => OK,
  },
}

/** May a project move from `from` to `to` given these facts? */
export function canTransition(
  from: ProjectStatus,
  to: ProjectStatus,
  facts: TransitionFacts,
): Verdict {
  if (from === to) return no('Already there.')
  const rule = RULES[from]?.[to]
  if (!rule) return no(`A ${STATUS_LABEL[from].toLowerCase()} project cannot move to ${STATUS_LABEL[to].toLowerCase()}.`)
  return rule(facts)
}

/** Every status this project may move to right now. */
export function legalTargets(from: ProjectStatus, facts: TransitionFacts): ProjectStatus[] {
  return ALL_STATUSES.filter((to) => canTransition(from, to, facts).ok)
}

/**
 * What happened on the job that can carry it along the pipeline by itself, so
 * nobody has to drag a card to say what the app already knows.
 *  - scheduled: a phase got a date        → approved becomes scheduled
 *  - work:      a timer started, or a phase moved off "not started"
 *                                          → approved / scheduled become in progress
 *  - finished:  a phase was completed, or a timer stopped
 *                                          → in progress becomes complete once
 *                                            every phase is done and no clock runs
 * Each step is taken only when canTransition() allows it, so an automatic move
 * can never do what the board (and the database) would refuse. Lead, Lost and
 * Closed are never entered automatically.
 */
export type PipelineEvent = 'scheduled' | 'work' | 'finished'

export function autoMoves(from: ProjectStatus, event: PipelineEvent, facts: TransitionFacts): ProjectStatus[] {
  const path: ProjectStatus[] = []
  let at = from
  const step = (to: ProjectStatus) => {
    if (!canTransition(at, to, facts).ok) return false
    path.push(to)
    at = to
    return true
  }
  if (event === 'scheduled') {
    if (at === 'approved') step('scheduled')
    return path
  }
  if (event === 'work') {
    if (at === 'approved' || at === 'scheduled') step('in_progress')
    return path
  }
  // finished: a job whose work got going without a timer still counts as started.
  if (at === 'approved' || at === 'scheduled') step('in_progress')
  if (at === 'in_progress') step('complete')
  return path
}

/** Statuses a brand-new project may start in. */
export const INITIAL_STATUSES: ProjectStatus[] = ['lead', 'estimating']

export function isProjectStatus(v: unknown): v is ProjectStatus {
  return typeof v === 'string' && (ALL_STATUSES as string[]).includes(v)
}

/** The facts as the database function `project_transition_facts()` returns them. */
export function factsFromRow(row: Record<string, unknown>): TransitionFacts {
  return {
    hasApprovedEstimate: Boolean(row.has_approved_estimate),
    hasScheduledPhase: Boolean(row.has_scheduled_phase),
    hasOpenPhase: Boolean(row.has_open_phase),
    hasRunningTimer: Boolean(row.has_running_timer),
    hasUnsignedChangeOrder: Boolean(row.has_unsigned_change_order),
    openBalanceCents: Number(row.open_balance_cents ?? 0),
  }
}

/** One project on the board, with the moves it may make right now. */
export interface PipelineCard {
  id: string
  title: string
  status: ProjectStatus
  address: string | null
  clientName: string | null
  facts: TransitionFacts
  targets: ProjectStatus[]
}
