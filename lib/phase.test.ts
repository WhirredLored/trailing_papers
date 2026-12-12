import { describe, expect, it } from 'vitest'
import {
  actualMinutesByPhase,
  formatClock,
  formatMinutes,
  formatVarianceBp,
  hoursToMinutes,
  lineHours,
  overlaps,
  phaseMatchesText,
  projectVariance,
  suggestPhase,
  validateManualTimes,
  variance,
} from '@/lib/phase'

const labor = {
  kind: 'labor' as const,
  unit: 'hour' as const,
  isOptional: false,
  isSelected: false,
}

describe('lineHours', () => {
  it('counts hour-priced labor', () => {
    expect(lineHours({ ...labor, quantity: 12.5 })).toBe(12.5)
  })
  it('gives a day rate no hours — same rule as C08 profitability', () => {
    expect(lineHours({ ...labor, unit: 'day', quantity: 2 })).toBeNull()
  })
  it('ignores materials and labor priced by area', () => {
    expect(lineHours({ ...labor, kind: 'material', quantity: 10 })).toBeNull()
    expect(lineHours({ ...labor, unit: 'sq', quantity: 10 })).toBeNull()
  })
  it('ignores an optional line the client did not take, counts one they did', () => {
    expect(lineHours({ ...labor, quantity: 4, isOptional: true, isSelected: false })).toBeNull()
    expect(lineHours({ ...labor, quantity: 4, isOptional: true, isSelected: true })).toBe(4)
  })
})

const phases = [
  { id: 'demo', name: 'Demo' },
  { id: 'wb', name: 'Water barrier' },
  { id: 'bb', name: 'Backerboard' },
  { id: 'jc', name: 'J-channel' },
  { id: 'sd', name: 'Siding' },
  { id: 'trim', name: 'Trim / soffit / fascia' },
  { id: 'clean', name: 'Cleanup' },
]

describe('phase matching', () => {
  it('matches whole words, plural or not', () => {
    expect(phaseMatchesText('J-channel', 'Install J-channels at windows')).toBe(true)
    expect(phaseMatchesText('J-channel', 'channel lock pliers')).toBe(false)
    expect(phaseMatchesText('Demo', 'Demolition of old siding')).toBe(false)
  })
  it('accepts any one alternative of a slashed name', () => {
    expect(phaseMatchesText('Trim / soffit / fascia', 'Soffit labor')).toBe(true)
    expect(phaseMatchesText('Trim / soffit / fascia', 'Fascia wrap')).toBe(true)
  })
  it('suggests from the group label first', () => {
    const s = suggestPhase({ description: 'Labor, install', groupLabel: 'Siding' }, phases)
    expect(s).toEqual({ phaseId: 'sd', candidateIds: ['sd'] })
  })
  it('falls through to the description when the label matches nothing', () => {
    const s = suggestPhase({ description: 'Water barrier labor', groupLabel: 'Ungrouped' }, phases)
    expect(s.phaseId).toBe('wb')
  })
  it('declines to guess when two phases match', () => {
    const s = suggestPhase({ description: 'Siding and trim labor', groupLabel: null }, phases)
    expect(s.phaseId).toBeNull()
    expect(s.candidateIds.sort()).toEqual(['sd', 'trim'])
  })
  it('an ambiguous label is not overruled by the description', () => {
    const s = suggestPhase({ description: 'Demo labor', groupLabel: 'Siding + trim' }, phases)
    expect(s.phaseId).toBeNull()
  })
  it('declines when nothing matches', () => {
    expect(suggestPhase({ description: 'Haul-away', groupLabel: null }, phases)).toEqual({
      phaseId: null,
      candidateIds: [],
    })
  })
})

describe('variance', () => {
  it('reports over, in minutes and basis points', () => {
    // 10 h estimated, 12 h 30 m actual → +150 min, +25%
    expect(variance(600, 750)).toEqual({
      estimatedMinutes: 600,
      actualMinutes: 750,
      varianceMinutes: 150,
      varianceBp: 2500,
      state: 'over',
    })
  })
  it('reports under', () => {
    const v = variance(480, 360)
    expect(v.varianceMinutes).toBe(-120)
    expect(v.varianceBp).toBe(-2500)
    expect(v.state).toBe('under')
  })
  it('calls ±5% on estimate, and just past it off', () => {
    expect(variance(1000, 1050).state).toBe('on')
    expect(variance(1000, 950).state).toBe('on')
    expect(variance(1000, 1051).state).toBe('over')
    expect(variance(1000, 949).state).toBe('under')
  })
  it('rounds half away from zero, symmetrically', () => {
    // 1/3 of a basis point either way of a half
    expect(variance(3, 4).varianceBp).toBe(3333)
    expect(variance(3, 2).varianceBp).toBe(-3333)
    // exactly half a basis point: 1 min over 20000 min = 0.5 bp
    expect(variance(20_000, 20_001).varianceBp).toBe(1)
    expect(variance(20_000, 19_999).varianceBp).toBe(-1)
  })
  it('has no percentage without an estimate', () => {
    expect(variance(null, 90)).toEqual({
      estimatedMinutes: null,
      actualMinutes: 90,
      varianceMinutes: null,
      varianceBp: null,
      state: 'no_estimate',
    })
  })
  it('treats a zero estimate as an estimate with no percentage', () => {
    expect(variance(0, 0).state).toBe('on')
    expect(variance(0, 30)).toMatchObject({ varianceMinutes: 30, varianceBp: null, state: 'over' })
  })
})

describe('projectVariance', () => {
  it('compares estimated phases only, and reports unestimated time beside it', () => {
    const v = projectVariance([
      { estimatedMinutes: 600, actualMinutes: 660 }, // demo +1h
      { estimatedMinutes: 1200, actualMinutes: 1080 }, // siding −2h
      { estimatedMinutes: null, actualMinutes: 90 }, // ad-hoc punch list
    ])
    expect(v.estimatedMinutes).toBe(1800)
    expect(v.actualMinutes).toBe(1740)
    expect(v.varianceMinutes).toBe(-60)
    expect(v.varianceBp).toBe(-333)
    expect(v.state).toBe('on')
    expect(v.totalActualMinutes).toBe(1830)
    expect(v.unestimatedActualMinutes).toBe(90)
  })
  it('with no estimates at all, says so rather than inventing one', () => {
    const v = projectVariance([{ estimatedMinutes: null, actualMinutes: 45 }])
    expect(v.state).toBe('no_estimate')
    expect(v.totalActualMinutes).toBe(45)
  })
  it('an empty project is zero, not an error', () => {
    const v = projectVariance([])
    expect(v.state).toBe('no_estimate')
    expect(v.totalActualMinutes).toBe(0)
  })
})

describe('actual minutes', () => {
  const now = new Date('2026-12-08T17:00:00Z')
  it('sums stored durations and counts a running timer up to now', () => {
    const m = actualMinutesByPhase(
      [
        {
          phaseId: 'a',
          startedAt: '2026-12-08T08:00:00Z',
          endedAt: '2026-12-08T10:00:00Z',
          durationMinutes: 120,
        },
        { phaseId: 'a', startedAt: '2026-12-08T16:15:30Z', endedAt: null, durationMinutes: null },
        {
          phaseId: 'b',
          startedAt: '2026-12-08T10:00:00Z',
          endedAt: '2026-12-08T10:20:00Z',
          durationMinutes: 20,
        },
      ],
      now,
    )
    expect(m.get('a')).toBe(120 + 44)
    expect(m.get('b')).toBe(20)
  })
  it('a running timer with a clock ahead of ours counts zero, not negative', () => {
    const m = actualMinutesByPhase(
      [{ phaseId: 'a', startedAt: '2026-12-08T17:05:00Z', endedAt: null, durationMinutes: null }],
      now,
    )
    expect(m.get('a')).toBe(0)
  })
})

describe('hoursToMinutes', () => {
  it('converts Postgres numeric strings and numbers', () => {
    expect(hoursToMinutes('12.50')).toBe(750)
    expect(hoursToMinutes(0.33)).toBe(20)
    expect(hoursToMinutes(null)).toBeNull()
    expect(hoursToMinutes('')).toBeNull()
    expect(hoursToMinutes('abc')).toBeNull()
    expect(hoursToMinutes(-1)).toBeNull()
  })
})

describe('manual entries', () => {
  const now = new Date('2026-12-08T17:00:00Z')
  it('accepts a finished block of time', () => {
    expect(validateManualTimes('2026-12-08T07:00:00Z', '2026-12-08T11:30:00Z', now)).toBeNull()
  })
  it('refuses end before start, over 24 h, and the future', () => {
    expect(validateManualTimes('2026-12-08T11:00:00Z', '2026-12-08T10:00:00Z', now)).toMatch(
      /after/,
    )
    expect(validateManualTimes('2026-12-08T11:00:00Z', '2026-12-08T11:00:00Z', now)).toMatch(
      /after/,
    )
    expect(validateManualTimes('2026-12-06T10:00:00Z', '2026-12-07T10:01:00Z', now)).toMatch(
      /24 hours/,
    )
    expect(validateManualTimes('2026-12-08T16:00:00Z', '2026-12-08T18:00:00Z', now)).toMatch(
      /not happened/,
    )
    expect(validateManualTimes('nope', '2026-12-08T10:00:00Z', now)).toMatch(/start and an end/)
  })
  it('detects overlap on half-open ranges, including a running timer', () => {
    const a = { startedAt: '2026-12-08T08:00:00Z', endedAt: '2026-12-08T10:00:00Z' }
    expect(
      overlaps(a, { startedAt: '2026-12-08T09:59:00Z', endedAt: '2026-12-08T11:00:00Z' }),
    ).toBe(true)
    expect(
      overlaps(a, { startedAt: '2026-12-08T10:00:00Z', endedAt: '2026-12-08T11:00:00Z' }),
    ).toBe(false)
    expect(overlaps(a, { startedAt: '2026-12-08T07:00:00Z', endedAt: null })).toBe(true)
    expect(overlaps(a, { startedAt: '2026-12-08T12:00:00Z', endedAt: null })).toBe(false)
  })
})

describe('formatting', () => {
  it('formats minutes, clocks and percentages', () => {
    expect(formatMinutes(185)).toBe('3h 05m')
    expect(formatMinutes(45)).toBe('45m')
    expect(formatMinutes(120)).toBe('2h')
    expect(formatMinutes(-90)).toBe('−1h 30m')
    expect(formatClock(3725)).toBe('1:02:05')
    expect(formatVarianceBp(1250)).toBe('+12.5%')
    expect(formatVarianceBp(-300)).toBe('−3%')
    expect(formatVarianceBp(0)).toBe('0%')
    expect(formatVarianceBp(-333)).toBe('−3.3%')
    expect(formatVarianceBp(1996)).toBe('+20%')
  })
})
