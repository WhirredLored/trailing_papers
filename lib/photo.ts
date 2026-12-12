/**
 * Phase-tagged photo sessions (C16) — the pure half: shared types, labels,
 * JPEG metadata stripping, checklist progress, timeline grouping and the
 * upload retry schedule. Imported by both the server and the browser, so it
 * must not import anything server-only.
 */

export const PHOTO_SESSION_KINDS = [
  'before',
  'progress',
  'after',
  'issue',
  'hidden_condition',
  'completion',
] as const
export type PhotoSessionKind = (typeof PHOTO_SESSION_KINDS)[number]

const KIND_LABELS: Record<PhotoSessionKind, string> = {
  before: 'Before',
  progress: 'Progress',
  after: 'After',
  issue: 'Issue',
  hidden_condition: 'Hidden condition',
  completion: 'Completion',
}

export function kindLabel(kind: PhotoSessionKind): string {
  return KIND_LABELS[kind]
}

export function isPhotoSessionKind(v: unknown): v is PhotoSessionKind {
  return typeof v === 'string' && (PHOTO_SESSION_KINDS as readonly string[]).includes(v)
}

/**
 * Damage and problems are documented for the contractor's own protection and
 * for change orders; they are not what a homeowner's progress set is for. A
 * photo from one of these sessions starts internal-only, and a shared set
 * includes it only when it is explicitly chosen (enforced in create_photo_set).
 */
export function defaultInternalOnly(kind: PhotoSessionKind): boolean {
  return kind === 'issue' || kind === 'hidden_condition'
}

// ---------------------------------------------------------------------------
// Shared shapes
// ---------------------------------------------------------------------------

export interface PhotoRow {
  id: string
  session_id: string
  captured_at: string
  caption: string | null
  checklist_label: string | null
  internal_only: boolean
  sort_order: number
  sha256: string
  width: number | null
  height: number | null
  has_location: boolean
}

export interface PhotoSessionRow {
  id: string
  project_id: string
  phase_id: string
  kind: PhotoSessionKind
  started_at: string
  ended_at: string | null
  notes: string | null
  weather_note: string | null
  created_by: string | null
}

export interface ChecklistItem {
  id: string
  phase_name: string
  label: string
  sort_order: number
}

export interface PhotoSetSummary {
  id: string
  title: string
  include_location: boolean
  created_at: string
  photo_count: number
  link: {
    id: string
    expires_at: string
    revoked_at: string | null
    view_count: number
    last_viewed_at: string | null
  } | null
}

export interface PhotoBoard {
  phases: { id: string; name: string; sort_order: number }[]
  sessions: PhotoSessionRow[]
  photos: PhotoRow[]
  checklist: ChecklistItem[]
  sets: PhotoSetSummary[]
}

// ---------------------------------------------------------------------------
// Checklist progress — guidance, never a requirement
// ---------------------------------------------------------------------------

export function normalizePhaseName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function checklistForPhase(items: ChecklistItem[], phaseName: string): ChecklistItem[] {
  const key = normalizePhaseName(phaseName)
  return items
    .filter((i) => normalizePhaseName(i.phase_name) === key)
    .sort((a, b) => a.sort_order - b.sort_order)
}

export interface ChecklistProgress {
  done: number
  total: number
  taken: Set<string>
}

/** Which shots on this phase's list have at least one live photo tagged to them. */
export function checklistProgress(
  items: ChecklistItem[],
  photos: { checklist_label: string | null }[],
): ChecklistProgress {
  const tagged = new Set(photos.map((p) => p.checklist_label).filter((l): l is string => !!l))
  const taken = new Set(items.filter((i) => tagged.has(i.label)).map((i) => i.label))
  return { done: taken.size, total: items.length, taken }
}

// ---------------------------------------------------------------------------
// Timeline: phase → session → photos
// ---------------------------------------------------------------------------

export interface TimelineFilter {
  phaseId?: string | null
  kind?: PhotoSessionKind | null
}

export interface TimelineGroup {
  phase: { id: string; name: string }
  sessions: { session: PhotoSessionRow; photos: PhotoRow[] }[]
}

export function groupTimeline(board: PhotoBoard, filter: TimelineFilter = {}): TimelineGroup[] {
  const byPhase = new Map<string, TimelineGroup>()
  const ordered = [...board.phases].sort((a, b) => a.sort_order - b.sort_order)
  for (const p of ordered) {
    if (filter.phaseId && p.id !== filter.phaseId) continue
    byPhase.set(p.id, { phase: { id: p.id, name: p.name }, sessions: [] })
  }
  const photosBySession = new Map<string, PhotoRow[]>()
  for (const ph of board.photos) {
    const list = photosBySession.get(ph.session_id) ?? []
    list.push(ph)
    photosBySession.set(ph.session_id, list)
  }
  const sessions = [...board.sessions].sort(
    (a, b) => new Date(a.started_at).getTime() - new Date(b.started_at).getTime(),
  )
  for (const s of sessions) {
    if (filter.kind && s.kind !== filter.kind) continue
    const group = byPhase.get(s.phase_id)
    if (!group) continue
    const photos = (photosBySession.get(s.id) ?? []).sort(
      (a, b) =>
        a.sort_order - b.sort_order ||
        new Date(a.captured_at).getTime() - new Date(b.captured_at).getTime(),
    )
    group.sessions.push({ session: s, photos })
  }
  return [...byPhase.values()].filter((g) => g.sessions.length > 0)
}

// ---------------------------------------------------------------------------
// Upload retry schedule
// ---------------------------------------------------------------------------

/**
 * Delay before retry `attempt` (1-based): 1s, 2s, 4s … capped at 30s, with
 * up to 25% jitter so thirty queued photos do not all retry in lock-step when
 * the signal comes back. `rand` is injectable for tests.
 */
export function retryDelayMs(attempt: number, rand: () => number = Math.random): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1))
  return Math.round(base * (1 + 0.25 * rand()))
}

/** Statuses worth retrying: the network, timeouts, rate limits and server errors. */
export function isRetryableStatus(status: number): boolean {
  return status === 0 || status === 408 || status === 429 || status >= 500
}

// ---------------------------------------------------------------------------
// JPEG metadata
// ---------------------------------------------------------------------------

/**
 * Remove APPn metadata segments (EXIF/GPS, XMP, IPTC, maker notes) and
 * comments from a JPEG, keeping everything needed to decode it. APP0 (JFIF)
 * and APP14 (Adobe colour transform) are kept; so is APP2 (ICC profile).
 *
 * The phone already re-encodes through a canvas, which writes no EXIF; this
 * is the server's guarantee that no GPS ever lands in a stored file, whatever
 * client sent it. Returns null if the bytes are not a well-formed JPEG.
 */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  const keep: Uint8Array[] = [bytes.subarray(0, 2)]
  let i = 2
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null
    // Fill bytes
    let j = i
    while (j < bytes.length && bytes[j] === 0xff) j++
    if (j >= bytes.length) return null
    const marker = bytes[j]!
    const segStart = j - 1
    if (marker === 0xda) {
      // Start of scan: the rest is entropy-coded data through EOI.
      keep.push(bytes.subarray(segStart))
      break
    }
    if (marker === 0xd9) {
      keep.push(bytes.subarray(segStart, j + 1))
      break
    }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      keep.push(bytes.subarray(segStart, j + 1))
      i = j + 1
      continue
    }
    if (j + 2 >= bytes.length) return null
    const len = (bytes[j + 1]! << 8) | bytes[j + 2]!
    if (len < 2) return null
    const segEnd = j + 1 + len
    if (segEnd > bytes.length) return null
    const isApp = marker >= 0xe0 && marker <= 0xef
    const drop = marker === 0xfe || (isApp && marker !== 0xe0 && marker !== 0xe2 && marker !== 0xee)
    if (!drop) keep.push(bytes.subarray(segStart, segEnd))
    i = segEnd
  }
  const total = keep.reduce((n, k) => n + k.length, 0)
  const out = new Uint8Array(total)
  let o = 0
  for (const k of keep) {
    out.set(k, o)
    o += k.length
  }
  return out
}

/** Width and height from a JPEG's SOFn segment, or null. */
export function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1]!
    if (marker === 0xff) {
      i++
      continue
    }
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!
    const isSof =
      marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      const height = (bytes[i + 5]! << 8) | bytes[i + 6]!
      const width = (bytes[i + 7]! << 8) | bytes[i + 8]!
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (marker === 0xda) return null
    i += 2 + len
  }
  return null
}

/** True if the JPEG still carries an EXIF (APP1 "Exif\0\0") segment. */
export function hasExif(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false
  let i = 2
  while (i + 9 < bytes.length && bytes[i] === 0xff) {
    const marker = bytes[i + 1]!
    if (marker === 0xda) return false
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!
    if (marker === 0xe1 && String.fromCharCode(...bytes.subarray(i + 4, i + 8)) === 'Exif') {
      return true
    }
    i += 2 + len
  }
  return false
}
