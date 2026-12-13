import { describe, expect, it } from 'vitest'
import {
  addDays,
  computeNudges,
  coversDay,
  daysSince,
  onToday,
  overHours,
  searchTerm,
  waitingOnClient,
  weekDays,
  weekSchedule,
  weekStart,
  type NudgeInput,
  type ScheduledPhase,
} from './workflow'

const fmt = (c: number) => `$${(c / 100).toFixed(2)}`

function phase(over: Partial<ScheduledPhase>): ScheduledPhase {
  return {
    id: 'p',
    name: 'Siding',
    status: 'not_started',
    projectId: 'j',
    projectTitle: 'Job',
    scheduledDate: null,
    scheduledEndDate: null,
    assignees: [],
    ...over,
  }
}

describe('dates', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
  })
  it('weeks start on Monday', () => {
    expect(weekStart('2026-12-13')).toBe('2026-12-07') // Sunday
    expect(weekStart('2026-12-07')).toBe('2026-12-07') // Monday
    expect(weekStart('2026-12-09')).toBe('2026-12-07')
    expect(weekDays('2026-12-28')).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ])
  })
  it('days since never goes negative', () => {
    expect(daysSince('2026-12-01T23:59:00Z', '2026-12-08')).toBe(7)
    expect(daysSince('2026-12-20T00:00:00Z', '2026-12-08')).toBe(0)
  })
})

describe('schedule', () => {
  it('a phase with no end date covers one day; a range covers every day in it', () => {
    expect(coversDay({ scheduledDate: '2026-12-09', scheduledEndDate: null }, '2026-12-09')).toBe(
      true,
    )
    expect(coversDay({ scheduledDate: '2026-12-09', scheduledEndDate: null }, '2026-12-10')).toBe(
      false,
    )
    const r = { scheduledDate: '2026-12-09', scheduledEndDate: '2026-12-11' }
    expect(
      ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].map((d) =>
        coversDay(r, d),
      ),
    ).toEqual([false, true, true, true, false])
    expect(coversDay({ scheduledDate: null, scheduledEndDate: null }, '2026-12-09')).toBe(false)
  })
  it('the week view puts a multi-day phase on each of its days', () => {
    const week = weekSchedule(
      [phase({ id: 'a', scheduledDate: '2026-12-05', scheduledEndDate: '2026-12-08' })],
      '2026-12-07',
    )
    expect(week.map((d) => d.phases.length)).toEqual([1, 1, 0, 0, 0, 0, 0])
  })
  it("today's list leaves out finished phases", () => {
    const list = onToday(
      [
        phase({ id: 'a', scheduledDate: '2026-12-09' }),
        phase({ id: 'b', scheduledDate: '2026-12-09', status: 'complete' }),
        phase({ id: 'c', scheduledDate: '2026-12-10' }),
      ],
      '2026-12-09',
    )
    expect(list.map((p) => p.id)).toEqual(['a'])
  })
})

describe('waiting on the client', () => {
  it('counts days and sorts longest-waiting first, linking each to its document', () => {
    const out = waitingOnClient(
      [
        {
          kind: 'estimate',
          id: 'e1',
          label: 'Estimate v1',
          projectId: 'j',
          projectTitle: 'J',
          clientName: null,
          issuedAt: '2026-12-08T10:00:00Z',
          totalCents: 1,
        },
        {
          kind: 'change_order',
          id: 'c1',
          label: 'CO #1',
          projectId: 'j',
          projectTitle: 'J',
          clientName: null,
          issuedAt: '2026-11-29T10:00:00Z',
          totalCents: 1,
        },
      ],
      '2026-12-09',
    )
    expect(out.map((w) => [w.id, w.daysWaiting, w.href])).toEqual([
      ['c1', 10, '/change-orders/c1'],
      ['e1', 1, '/estimates/e1'],
    ])
  })
})

describe('over hours', () => {
  const now = new Date('2026-12-09T12:00:00Z')
  it('lists only phases past the ±5% band, worst first', () => {
    const out = overHours(
      [
        { id: 'a', name: 'A', projectId: 'j', projectTitle: 'J', estimatedHours: 10 },
        { id: 'b', name: 'B', projectId: 'j', projectTitle: 'J', estimatedHours: '10' },
        { id: 'c', name: 'C', projectId: 'j', projectTitle: 'J', estimatedHours: 10 },
        { id: 'd', name: 'D', projectId: 'j', projectTitle: 'J', estimatedHours: null },
      ],
      [
        { phaseId: 'a', startedAt: '', endedAt: '', durationMinutes: 630 }, // +5% → on
        { phaseId: 'b', startedAt: '', endedAt: '', durationMinutes: 720 }, // +20%
        { phaseId: 'c', startedAt: '', endedAt: '', durationMinutes: 600 },
        // a running timer counts to `now`: 2h on top of c's 10h
        { phaseId: 'c', startedAt: '2026-12-09T10:00:00Z', endedAt: null, durationMinutes: null },
        { phaseId: 'd', startedAt: '', endedAt: '', durationMinutes: 900 }, // no estimate → never over
      ],
      now,
    )
    expect(out.map((o) => [o.phaseId, o.overMinutes, o.varianceBp])).toEqual([
      ['b', 120, 2000],
      ['c', 120, 2000],
    ])
  })
})

describe('nudges', () => {
  const base: NudgeInput = { estimates: [], changeOrders: [], entries: [], invoices: [] }
  const today = '2026-12-09'

  it('an estimate fires only when 7+ days old and never viewed', () => {
    const est = (id: string, issuedAt: string, views: number) => ({
      id,
      label: id,
      projectTitle: 'J',
      clientName: 'Pat',
      issuedAt,
      views,
    })
    const out = computeNudges(
      {
        ...base,
        estimates: [
          est('old-unviewed', '2026-12-02T09:00:00Z', 0), // exactly 7 days
          est('young-unviewed', '2026-12-03T09:00:00Z', 0), // 6 days
          est('old-viewed', '2026-11-01T09:00:00Z', 1),
        ],
      },
      today,
      fmt,
    )
    expect(out.map((n) => n.key)).toEqual(['estimate_unviewed:old-unviewed'])
    expect(out[0]).toMatchObject({
      actionLabel: 'Resend the link',
      href: '/estimates/old-unviewed',
    })
  })

  it('an unsigned change order fires only while its own project has active time', () => {
    const co = {
      id: 'co',
      number: 2,
      title: 'Rot',
      projectId: 'j1',
      projectTitle: 'J1',
      issuedAt: '2026-12-05T12:00:00Z',
    }
    const run = (entries: NudgeInput['entries']) =>
      computeNudges({ ...base, changeOrders: [co], entries }, today, fmt)
    expect(run([])).toEqual([])
    // time logged before it went out does not count
    expect(
      run([
        { projectId: 'j1', startedAt: '2026-12-04T08:00:00Z', endedAt: '2026-12-04T12:00:00Z' },
      ]),
    ).toEqual([])
    // time on another project does not count
    expect(run([{ projectId: 'j2', startedAt: '2026-12-06T08:00:00Z', endedAt: null }])).toEqual([])
    // a running timer counts
    expect(
      run([{ projectId: 'j1', startedAt: '2026-12-01T08:00:00Z', endedAt: null }]).map(
        (n) => n.href,
      ),
    ).toEqual(['/change-orders/co'])
    // time logged after it went out counts
    expect(
      run([
        { projectId: 'j1', startedAt: '2026-12-06T08:00:00Z', endedAt: '2026-12-06T12:00:00Z' },
      ])[0],
    ).toMatchObject({
      kind: 'change_order_unsigned_work',
      actionLabel: 'Get it signed',
    })
  })

  it('an invoice fires only when past due with a balance, never for drafts, paid or credit notes', () => {
    const inv = (id: string, over: Partial<NudgeInput['invoices'][number]>) => ({
      id,
      numberText: id,
      clientName: 'Pat',
      dueDate: '2026-12-01',
      balanceCents: 10_000,
      status: 'issued',
      kind: 'progress',
      ...over,
    })
    const out = computeNudges(
      {
        ...base,
        invoices: [
          inv('late', {}),
          inv('partial', { status: 'partially_paid', balanceCents: 2_500 }),
          inv('due-today', { dueDate: today }),
          inv('paid', { status: 'paid', balanceCents: 0 }),
          inv('draft', { status: 'draft' }),
          inv('credit', { kind: 'credit_note' }),
          inv('zero', { balanceCents: 0 }),
        ],
      },
      today,
      fmt,
    )
    expect(out.map((n) => n.key)).toEqual(['invoice_past_due:late', 'invoice_past_due:partial'])
    expect(out[0]).toMatchObject({
      title: 'late is 8 days past due',
      detail: 'Pat owes $100.00.',
      href: '/invoices/late',
    })
  })
})

describe('search term', () => {
  it('strips filter syntax and wildcards, and refuses short terms', () => {
    expect(searchTerm('  Smith, (Jo)%_* ')).toBe('Smith Jo')
    expect(searchTerm('E-0042')).toBe('E-0042')
    expect(searchTerm('a')).toBeNull()
    expect(searchTerm('%%')).toBeNull()
    expect(searchTerm(42)).toBeNull()
    expect(searchTerm('x'.repeat(100))!.length).toBe(60)
  })
})
