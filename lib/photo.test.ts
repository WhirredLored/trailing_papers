import { describe, expect, it } from 'vitest'
import {
  checklistForPhase,
  checklistProgress,
  defaultInternalOnly,
  groupTimeline,
  hasExif,
  isPhotoSessionKind,
  isRetryableStatus,
  jpegDimensions,
  retryDelayMs,
  stripJpegMetadata,
  type ChecklistItem,
  type PhotoBoard,
  type PhotoRow,
  type PhotoSessionRow,
} from './photo'

function seg(marker: number, payload: number[]): number[] {
  const len = payload.length + 2
  return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload]
}
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0))

/** A structurally valid JPEG: SOI, APP0, APP1 Exif (fake GPS), APP2 ICC, COM, SOF0, SOS, data, EOI. */
function fakeJpeg(width = 640, height = 480): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...seg(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...seg(0xe1, [...ascii('Exif'), 0, 0, ...ascii('GPSLatitude=45.1234')]),
    ...seg(0xe2, [...ascii('ICC_PROFILE'), 0, 1, 1]),
    ...seg(0xed, [...ascii('Photoshop 3.0'), 0]),
    ...seg(0xfe, ascii('a comment')),
    ...seg(0xc0, [
      8,
      (height >> 8) & 0xff,
      height & 0xff,
      (width >> 8) & 0xff,
      width & 0xff,
      1,
      1,
      0x11,
      0,
    ]),
    ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
    0x12,
    0x34,
    0xff,
    0x00,
    0x56,
    0xff,
    0xd9,
  ])
}

describe('stripJpegMetadata', () => {
  it('removes EXIF/GPS, IPTC and comments but keeps JFIF, ICC, frame and scan', () => {
    const src = fakeJpeg()
    expect(hasExif(src)).toBe(true)
    const out = stripJpegMetadata(src)!
    expect(out).not.toBeNull()
    expect(hasExif(out)).toBe(false)
    const text = String.fromCharCode(...out)
    expect(text).not.toContain('GPSLatitude')
    expect(text).not.toContain('Photoshop')
    expect(text).not.toContain('a comment')
    expect(text).toContain('JFIF')
    expect(text).toContain('ICC_PROFILE')
    expect(jpegDimensions(out)).toEqual({ width: 640, height: 480 })
    // Entropy-coded data (including a stuffed 0xFF00) and EOI survive byte-for-byte.
    expect(Array.from(out.slice(-7))).toEqual([0x12, 0x34, 0xff, 0x00, 0x56, 0xff, 0xd9])
  })

  it('is idempotent on an already-clean file', () => {
    const once = stripJpegMetadata(fakeJpeg())!
    expect(Array.from(stripJpegMetadata(once)!)).toEqual(Array.from(once))
  })

  it('rejects things that are not JPEGs or are truncated', () => {
    expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull()
    const src = fakeJpeg()
    expect(stripJpegMetadata(src.slice(0, 12))).toBeNull()
  })
})

describe('jpegDimensions', () => {
  it('reads width and height from the frame header', () => {
    expect(jpegDimensions(fakeJpeg(2048, 1536))).toEqual({ width: 2048, height: 1536 })
    expect(jpegDimensions(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('kinds', () => {
  it('validates kinds and defaults issue photos to internal-only', () => {
    expect(isPhotoSessionKind('hidden_condition')).toBe(true)
    expect(isPhotoSessionKind('selfie')).toBe(false)
    expect(defaultInternalOnly('issue')).toBe(true)
    expect(defaultInternalOnly('hidden_condition')).toBe(true)
    expect(defaultInternalOnly('progress')).toBe(false)
    expect(defaultInternalOnly('after')).toBe(false)
  })
})

describe('checklists', () => {
  const items: ChecklistItem[] = [
    { id: '1', phase_name: 'Water barrier', label: 'Overlap at seams', sort_order: 0 },
    { id: '2', phase_name: 'Water barrier', label: 'Flashing at penetrations', sort_order: 1 },
    { id: '3', phase_name: 'Siding', label: 'Courses level', sort_order: 0 },
  ]
  it('matches a phase name loosely (case, spacing)', () => {
    expect(checklistForPhase(items, '  water   BARRIER ').map((i) => i.id)).toEqual(['1', '2'])
    expect(checklistForPhase(items, 'Demo')).toEqual([])
  })
  it('counts each listed shot once, and ignores labels not on the list', () => {
    const list = checklistForPhase(items, 'Water barrier')
    const p = checklistProgress(list, [
      { checklist_label: 'Overlap at seams' },
      { checklist_label: 'Overlap at seams' },
      { checklist_label: 'Courses level' },
      { checklist_label: null },
    ])
    expect(p.done).toBe(1)
    expect(p.total).toBe(2)
    expect(p.taken.has('Overlap at seams')).toBe(true)
  })
})

describe('groupTimeline', () => {
  const phase = (id: string, name: string, sort_order: number) => ({ id, name, sort_order })
  const session = (
    id: string,
    phase_id: string,
    kind: PhotoSessionRow['kind'],
    started_at: string,
  ): PhotoSessionRow => ({
    id,
    project_id: 'p',
    phase_id,
    kind,
    started_at,
    ended_at: null,
    notes: null,
    weather_note: null,
    created_by: null,
  })
  const photo = (id: string, session_id: string, sort_order: number): PhotoRow => ({
    id,
    session_id,
    sort_order,
    captured_at: '2026-12-01T10:00:00Z',
    caption: null,
    checklist_label: null,
    internal_only: false,
    sha256: 'a'.repeat(64),
    width: 1,
    height: 1,
    has_location: false,
  })
  const board: PhotoBoard = {
    phases: [phase('B', 'Siding', 2), phase('A', 'Demo', 1)],
    sessions: [
      session('s2', 'A', 'after', '2026-12-02T10:00:00Z'),
      session('s1', 'A', 'before', '2026-12-01T10:00:00Z'),
      session('s3', 'B', 'issue', '2026-12-03T10:00:00Z'),
    ],
    photos: [photo('x2', 's1', 1), photo('x1', 's1', 0), photo('y', 's3', 0)],
    checklist: [],
    sets: [],
  }
  it('groups phase → session in phase order and time order, photos by sort order', () => {
    const g = groupTimeline(board)
    expect(g.map((x) => x.phase.name)).toEqual(['Demo', 'Siding'])
    expect(g[0]!.sessions.map((s) => s.session.id)).toEqual(['s1', 's2'])
    expect(g[0]!.sessions[0]!.photos.map((p) => p.id)).toEqual(['x1', 'x2'])
  })
  it('filters by phase and by kind, dropping empty phases', () => {
    expect(groupTimeline(board, { phaseId: 'B' }).map((x) => x.phase.id)).toEqual(['B'])
    const issues = groupTimeline(board, { kind: 'issue' })
    expect(issues.map((x) => x.phase.id)).toEqual(['B'])
    expect(groupTimeline(board, { phaseId: 'A', kind: 'issue' })).toEqual([])
  })
})

describe('upload retry schedule', () => {
  it('backs off exponentially with a cap and bounded jitter', () => {
    expect(retryDelayMs(1, () => 0)).toBe(1000)
    expect(retryDelayMs(2, () => 0)).toBe(2000)
    expect(retryDelayMs(4, () => 0)).toBe(8000)
    expect(retryDelayMs(20, () => 0)).toBe(30000)
    expect(retryDelayMs(1, () => 1)).toBe(1250)
  })
  it('retries the network and the server, not the request', () => {
    expect(isRetryableStatus(0)).toBe(true)
    expect(isRetryableStatus(503)).toBe(true)
    expect(isRetryableStatus(429)).toBe(true)
    expect(isRetryableStatus(400)).toBe(false)
    expect(isRetryableStatus(404)).toBe(false)
  })
})
