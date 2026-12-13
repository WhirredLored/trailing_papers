import { describe, expect, it } from 'vitest'
import {
  ALL_STATUSES,
  autoMoves,
  canTransition,
  legalTargets,
  type ProjectStatus,
  type TransitionFacts,
} from './pipeline'

const none: TransitionFacts = {
  hasApprovedEstimate: false,
  hasScheduledPhase: false,
  hasOpenPhase: false,
  hasRunningTimer: false,
  hasUnsignedChangeOrder: false,
  openBalanceCents: 0,
}
const all: TransitionFacts = {
  hasApprovedEstimate: true,
  hasScheduledPhase: true,
  hasOpenPhase: true,
  hasRunningTimer: true,
  hasUnsignedChangeOrder: true,
  openBalanceCents: 1,
}

describe('canTransition', () => {
  it('never allows staying put', () => {
    for (const s of ALL_STATUSES) expect(canTransition(s, s, none).ok).toBe(false)
  })

  it('cannot reach approved without a signed estimate', () => {
    expect(canTransition('estimating', 'approved', none)).toEqual({
      ok: false,
      reason: 'Needs a signed estimate.',
    })
    expect(canTransition('lead', 'approved', none).ok).toBe(false)
    expect(canTransition('estimating', 'approved', { ...none, hasApprovedEstimate: true }).ok).toBe(true)
    expect(canTransition('lead', 'approved', { ...none, hasApprovedEstimate: true }).ok).toBe(true)
  })

  it('needs a scheduled phase to become scheduled', () => {
    expect(canTransition('approved', 'scheduled', none).ok).toBe(false)
    expect(canTransition('approved', 'scheduled', { ...none, hasScheduledPhase: true }).ok).toBe(true)
  })

  it('cannot complete with open phases or a running timer', () => {
    expect(canTransition('in_progress', 'complete', { ...none, hasOpenPhase: true }).ok).toBe(false)
    expect(canTransition('in_progress', 'complete', { ...none, hasRunningTimer: true }).ok).toBe(false)
    expect(canTransition('in_progress', 'complete', none).ok).toBe(true)
  })

  it('cannot close with money owed or an unsigned change order', () => {
    expect(canTransition('complete', 'closed', { ...none, openBalanceCents: 1 }).ok).toBe(false)
    expect(canTransition('complete', 'closed', { ...none, hasUnsignedChangeOrder: true }).ok).toBe(false)
    expect(canTransition('complete', 'closed', none).ok).toBe(true)
  })

  it('closed is final', () => {
    expect(legalTargets('closed', none)).toEqual([])
    expect(legalTargets('closed', all)).toEqual([])
  })

  it('a signed job cannot fall back to lead, estimating or lost', () => {
    for (const from of ['approved', 'scheduled', 'in_progress', 'complete'] as ProjectStatus[]) {
      for (const to of ['lead', 'estimating', 'lost'] as ProjectStatus[]) {
        expect(canTransition(from, to, all).ok, `${from}→${to}`).toBe(false)
      }
    }
  })

  it('a lost lead can be revived, but only to lead', () => {
    expect(legalTargets('lost', all)).toEqual(['lead'])
  })

  it('never skips straight to complete or closed', () => {
    for (const from of ['lead', 'estimating', 'approved', 'scheduled'] as ProjectStatus[]) {
      expect(canTransition(from, 'complete', none).ok).toBe(false)
      expect(canTransition(from, 'closed', none).ok).toBe(false)
    }
  })

  it('lists the exact legal targets with no facts', () => {
    expect(legalTargets('lead', none)).toEqual(['estimating', 'lost'])
    expect(legalTargets('estimating', none)).toEqual(['lead', 'lost'])
    expect(legalTargets('approved', none)).toEqual(['in_progress'])
    expect(legalTargets('scheduled', none)).toEqual(['approved', 'in_progress'])
    expect(legalTargets('in_progress', none)).toEqual(['complete'])
    expect(legalTargets('complete', none)).toEqual(['in_progress', 'closed'])
  })

  it('every refusal carries a reason', () => {
    for (const from of ALL_STATUSES)
      for (const to of ALL_STATUSES)
        for (const f of [none, all]) {
          const v = canTransition(from, to, f)
          if (!v.ok) expect(v.reason.length).toBeGreaterThan(3)
        }
  })
})

describe('autoMoves', () => {
  const done = { ...none, hasApprovedEstimate: true, hasScheduledPhase: true }
  const open = { ...done, hasOpenPhase: true }

  it('a dated phase schedules an approved job, and nothing else', () => {
    expect(autoMoves('approved', 'scheduled', open)).toEqual(['scheduled'])
    expect(autoMoves('approved', 'scheduled', none)).toEqual([])
    for (const s of ALL_STATUSES.filter((x) => x !== 'approved'))
      expect(autoMoves(s, 'scheduled', open)).toEqual([])
  })

  it('work starts an approved or scheduled job, never a lead', () => {
    expect(autoMoves('approved', 'work', open)).toEqual(['in_progress'])
    expect(autoMoves('scheduled', 'work', open)).toEqual(['in_progress'])
    for (const s of ['lead', 'estimating', 'in_progress', 'complete', 'closed', 'lost'] as ProjectStatus[])
      expect(autoMoves(s, 'work', all)).toEqual([])
  })

  it('finishing completes the job only when every phase is done and no clock runs', () => {
    expect(autoMoves('in_progress', 'finished', done)).toEqual(['complete'])
    expect(autoMoves('in_progress', 'finished', open)).toEqual([])
    expect(autoMoves('in_progress', 'finished', { ...done, hasRunningTimer: true })).toEqual([])
    expect(autoMoves('scheduled', 'finished', done)).toEqual(['in_progress', 'complete'])
    expect(autoMoves('scheduled', 'finished', open)).toEqual(['in_progress'])
  })

  it('never closes, loses or reopens a job', () => {
    for (const s of ALL_STATUSES)
      for (const e of ['scheduled', 'work', 'finished'] as const)
        for (const f of [none, all, done, open]) {
          const path = autoMoves(s, e, f)
          expect(path).not.toContain('closed')
          expect(path).not.toContain('lost')
          expect(path).not.toContain('lead')
          // every step it takes is one the board would offer
          let at = s
          for (const to of path) {
            expect(canTransition(at, to, f).ok).toBe(true)
            at = to
          }
        }
  })
})
