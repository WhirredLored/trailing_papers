/**
 * Status codes in plain words. The database speaks `in_progress` and
 * `partially_paid`; the screen should not. `kind` matters only where one code
 * means different things: an estimate or change order that is "approved" was
 * signed by the client; a project that is "approved" has a signed contract.
 */
const WORDS: Record<string, string> = {
  draft: 'Draft',
  issued: 'Sent',
  approved: 'Approved',
  declined: 'Declined',
  void: 'Void',
  expired: 'Expired',
  superseded: 'Replaced',
  lead: 'Lead',
  estimating: 'Estimating',
  scheduled: 'Scheduled',
  in_progress: 'In progress',
  not_started: 'Not started',
  blocked: 'Blocked',
  complete: 'Complete',
  closed: 'Closed',
  lost: 'Lost',
  paid: 'Paid',
  partially_paid: 'Partly paid',
  pending: 'Processing',
  succeeded: 'Received',
  failed: 'Failed',
  canceled: 'Canceled',
  refunded: 'Refunded',
  active: 'Active',
  restricted: 'Needs attention',
}

export type LabelKind = 'document' | 'other'

export function humanStatus(status: string | null | undefined, kind: LabelKind = 'other'): string {
  if (!status) return ''
  if (kind === 'document' && status === 'approved') return 'Signed'
  return WORDS[status] ?? status.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase())
}
