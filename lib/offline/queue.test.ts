import { describe, expect, it } from 'vitest'
import {
  QUEUED_BYTES_WARNING,
  afterAttempt,
  blockedBy,
  classify,
  pendingFieldValues,
  queuedBytes,
  runnable,
  storagePressure,
  type QueueItem,
} from '@/lib/offline/queue'

const U = 'user-1'

function item(id: string, over: Partial<QueueItem> = {}): QueueItem {
  return {
    id,
    kind: 'photo',
    userId: U,
    projectId: 'p1',
    label: id,
    createdAt: 1000,
    status: 'queued',
    attempts: 0,
    lastError: null,
    nextAttemptAt: 0,
    deps: [],
    request: { method: 'POST', url: '/x', body: {} },
    ...over,
  }
}

describe('runnable', () => {
  it('sends oldest first', () => {
    const r = runnable([item('b', { createdAt: 2 }), item('a', { createdAt: 1 })], 10, U)
    expect(r.map((i) => i.id)).toEqual(['a', 'b'])
  })

  it('holds a photo until its session has landed (left the queue)', () => {
    const session = item('s', { kind: 'photo_session', createdAt: 1 })
    const photo = item('p', { deps: ['s'], createdAt: 2 })
    expect(runnable([session, photo], 10, U).map((i) => i.id)).toEqual(['s'])
    expect(runnable([photo], 10, U).map((i) => i.id)).toEqual(['p'])
  })

  it('waits out the back-off, then retries', () => {
    const w = item('w', { status: 'waiting', nextAttemptAt: 500 })
    expect(runnable([w], 499, U)).toEqual([])
    expect(runnable([w], 500, U).map((i) => i.id)).toEqual(['w'])
  })

  it('never resends a failed item on its own, and never blocks the rest on it', () => {
    const r = runnable([item('f', { status: 'failed' }), item('ok')], 10, U)
    expect(r.map((i) => i.id)).toEqual(['ok'])
  })

  it('only sends what the signed-in user captured', () => {
    const r = runnable([item('mine'), item('theirs', { userId: 'user-2' })], 10, U)
    expect(r.map((i) => i.id)).toEqual(['mine'])
    expect(runnable([item('mine')], 10, null)).toEqual([])
  })

  it('skips an item already being sent', () => {
    expect(runnable([item('s', { status: 'sending' })], 10, U)).toEqual([])
  })
})

describe('blockedBy', () => {
  it('names a failed dep', () => {
    const dep = item('s', { status: 'failed' })
    expect(blockedBy(item('p', { deps: ['s'] }), [dep])?.id).toBe('s')
    expect(blockedBy(item('p', { deps: ['s'] }), [item('s')])).toBeNull()
  })
})

describe('classify', () => {
  it('reads an answer', () => {
    expect(classify(200, null)).toBe('done')
    expect(classify(201, null)).toBe('done')
    expect(classify(0, null)).toBe('retry')
    expect(classify(503, null)).toBe('retry')
    expect(classify(429, null)).toBe('retry')
    expect(classify(401, null)).toBe('signin')
    expect(classify(400, 'Photo hash mismatch.')).toBe('retry')
    expect(classify(400, 'Pick a phase.')).toBe('failed')
    expect(classify(409, 'overlaps')).toBe('failed')
    expect(classify(404, null)).toBe('failed')
  })
})

describe('afterAttempt', () => {
  it('backs off on no signal and keeps the item', () => {
    const next = afterAttempt(item('a', { attempts: 3 }), 'retry', null, 1000, () => 0)
    expect(next.status).toBe('waiting')
    expect(next.nextAttemptAt).toBe(1000 + 4000)
    expect(next.lastError).toBe('No connection.')
  })

  it('marks a refusal failed, with the reason, and keeps it', () => {
    const next = afterAttempt(item('a'), 'failed', 'Pick a phase.', 1000)
    expect(next.status).toBe('failed')
    expect(next.lastError).toBe('Pick a phase.')
  })

  it('waits for a sign-in rather than failing', () => {
    const next = afterAttempt(item('a'), 'signin', null, 1000)
    expect(next.status).toBe('waiting')
    expect(next.lastError).toMatch(/sign in/i)
  })
})

describe('storage', () => {
  it('counts queued photo bytes', () => {
    const a = item('a', { blobs: { photo: new Blob([new Uint8Array(10)]) } })
    const b = item('b', { blobs: { photo: new Blob([new Uint8Array(5)]), t: new Blob(['x']) } })
    expect(queuedBytes([a, b, item('c')])).toBe(16)
  })

  it('warns past the threshold or near the quota, never otherwise', () => {
    expect(storagePressure(10, { usage: 10, quota: 1000 }).warn).toBe(false)
    expect(storagePressure(QUEUED_BYTES_WARNING + 1, null).warn).toBe(true)
    expect(storagePressure(10, { usage: 900, quota: 1000 }).warn).toBe(true)
  })
})

describe('pendingFieldValues', () => {
  it('overlays the newest pending value per field', () => {
    const w = (id: string, field: string, value: string | null, at: string) =>
      item(id, {
        kind: 'field_write',
        request: {
          method: 'POST',
          url: '/api/sync/field-write',
          body: { entity: 'phase', entity_id: 'ph1', field, value, changed_at: at },
        },
      })
    const m = pendingFieldValues(
      [
        w('2', 'status', 'complete', '2026-12-12T10:05:00Z'),
        w('1', 'status', 'in_progress', '2026-12-12T10:00:00Z'),
        w('3', 'notes', null, '2026-12-12T10:01:00Z'),
      ],
      'phase',
    )
    expect(m.get('ph1')).toEqual({ status: 'complete', notes: null })
    expect(pendingFieldValues([], 'phase').size).toBe(0)
  })
})
