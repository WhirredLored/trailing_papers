import { describe, expect, it } from 'vitest'
import { humanStatus } from './labels'

describe('humanStatus', () => {
  it('turns codes into words', () => {
    expect(humanStatus('in_progress')).toBe('In progress')
    expect(humanStatus('partially_paid')).toBe('Partly paid')
    expect(humanStatus('issued')).toBe('Sent')
  })
  it('a signed document reads Signed; a project reads Approved', () => {
    expect(humanStatus('approved', 'document')).toBe('Signed')
    expect(humanStatus('approved')).toBe('Approved')
  })
  it('an unknown code is still readable, and empty is empty', () => {
    expect(humanStatus('awaiting_parts')).toBe('Awaiting parts')
    expect(humanStatus(null)).toBe('')
  })
})
