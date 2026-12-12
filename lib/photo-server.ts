import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import type { Outcome } from '@/lib/change-order-server'
import {
  DEFAULT_SHARE_EXPIRY_DAYS,
  generateShareToken,
  hashShareToken,
  recordShareLinkView,
  type AccessLogInput,
} from '@/lib/share-server'
import {
  defaultInternalOnly,
  isPhotoSessionKind,
  jpegDimensions,
  stripJpegMetadata,
  type ChecklistItem,
  type PhotoBoard,
  type PhotoRow,
  type PhotoSessionKind,
  type PhotoSessionRow,
  type PhotoSetSummary,
} from '@/lib/photo'

/**
 * Phase-tagged photo sessions (C16) — server side.
 *
 * Service-role client, explicit company filter on every query (RLS is the
 * boundary for anything a browser reads directly). Photo bytes are write-once:
 * the server strips metadata, hashes what it stores, and the row's hash, time
 * and position can never change afterwards (photo_guard).
 */

type Db = SupabaseClient<Database>

export const PROJECT_PHOTOS_BUCKET = 'project-photos'
/** A downscaled phone JPEG is a few hundred KB; this is generous headroom. */
export const MAX_PHOTO_BYTES = 3 * 1024 * 1024
export const MAX_THUMB_BYTES = 200 * 1024

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function fail(status: number, error: string): { ok: false; status: number; error: string } {
  return { ok: false, status, error }
}

function dbError(
  error: { message: string; code?: string } | null,
  fallback: string,
): { ok: false; status: number; error: string } {
  const code = error?.code
  const status =
    code === 'P0002'
      ? 404
      : code === '42501' || code === '22000'
        ? 409
        : code === '23514'
          ? 400
          : 500
  return { ok: false, status, error: error?.message ?? fallback }
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function trimOrNull(v: unknown, max: number): string | null | undefined {
  if (v === undefined) return undefined
  if (v === null) return null
  if (typeof v !== 'string') return undefined
  const t = v.trim()
  return t ? t.slice(0, max) : null
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

async function loadChecklist(
  db: Db,
  params: { companyId: string; actorId: string },
): Promise<Outcome<{ checklist: ChecklistItem[] }>> {
  // First use seeds the exterior shot lists (C16 item 3).
  const seeded = await db.rpc('ensure_default_photo_checklists', {
    p_company_id: params.companyId,
    p_actor: params.actorId,
  })
  if (seeded.error) return dbError(seeded.error, 'Could not load checklists.')
  const { data, error } = await db
    .from('photo_checklist_item')
    .select('id, phase_name, label, sort_order')
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .order('phase_name')
    .order('sort_order')
  if (error) return dbError(error, 'Could not load checklists.')
  return { ok: true, checklist: data ?? [] }
}

export async function listChecklist(
  db: Db,
  params: { companyId: string; actorId: string },
): Promise<Outcome<{ checklist: ChecklistItem[] }>> {
  return loadChecklist(db, params)
}

export async function loadPhotoBoard(
  db: Db,
  params: { companyId: string; projectId: string; actorId: string },
): Promise<Outcome<{ board: PhotoBoard }>> {
  const { companyId, projectId } = params
  const { data: project } = await db
    .from('project')
    .select('id')
    .eq('id', projectId)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!project) return fail(404, 'Project not found.')

  const [phases, sessions, sets, checklist] = await Promise.all([
    db
      .from('phase')
      .select('id, name, sort_order')
      .eq('company_id', companyId)
      .eq('project_id', projectId)
      .is('deleted_at', null)
      .order('sort_order'),
    db
      .from('photo_session')
      .select(
        'id, project_id, phase_id, kind, started_at, ended_at, notes, weather_note, created_by',
      )
      .eq('company_id', companyId)
      .eq('project_id', projectId)
      .is('deleted_at', null)
      .order('started_at'),
    db
      .from('photo_set')
      .select(
        'id, title, include_location, created_at, items:photo_set_item(count), links:share_link(id, expires_at, revoked_at, view_count, last_viewed_at, created_at)',
      )
      .eq('company_id', companyId)
      .eq('project_id', projectId)
      .order('created_at', { ascending: false }),
    loadChecklist(db, { companyId, actorId: params.actorId }),
  ])
  if (phases.error) return dbError(phases.error, 'Could not load phases.')
  if (sessions.error) return dbError(sessions.error, 'Could not load photo sessions.')
  if (sets.error) return dbError(sets.error, 'Could not load shared sets.')
  if (!checklist.ok) return checklist

  const sessionIds = (sessions.data ?? []).map((s) => s.id)
  let photos: PhotoRow[] = []
  if (sessionIds.length > 0) {
    const { data, error } = await db
      .from('photo')
      .select(
        'id, session_id, captured_at, caption, checklist_label, internal_only, sort_order, sha256, width, height, device_lat',
      )
      .eq('company_id', companyId)
      .in('session_id', sessionIds)
      .is('deleted_at', null)
      .order('sort_order')
    if (error) return dbError(error, 'Could not load photos.')
    photos = (data ?? []).map(({ device_lat, ...p }) => ({
      ...p,
      has_location: device_lat !== null,
    }))
  }

  const setRows: PhotoSetSummary[] = (sets.data ?? []).map((s) => {
    const items = s.items as unknown as { count: number }[] | null
    const links = (s.links ?? []) as {
      id: string
      expires_at: string
      revoked_at: string | null
      view_count: number
      last_viewed_at: string | null
      created_at: string
    }[]
    const link = links.sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null
    return {
      id: s.id,
      title: s.title,
      include_location: s.include_location,
      created_at: s.created_at,
      photo_count: items?.[0]?.count ?? 0,
      link: link
        ? {
            id: link.id,
            expires_at: link.expires_at,
            revoked_at: link.revoked_at,
            view_count: link.view_count,
            last_viewed_at: link.last_viewed_at,
          }
        : null,
    }
  })

  return {
    ok: true,
    board: {
      phases: phases.data ?? [],
      sessions: (sessions.data ?? []) as PhotoSessionRow[],
      photos,
      checklist: checklist.checklist,
      sets: setRows,
    },
  }
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export interface SessionInput {
  phaseId: string
  kind: PhotoSessionKind
  notes: string | null
  weatherNote: string | null
  /** C17: the phone's id for the session — its idempotency key when queued offline. */
  id?: string | null
  /** C17: when the session was started on the phone (offline). */
  startedAt?: string | null
  capturedOffline?: boolean
}

export function parseSessionInput(
  body: Record<string, unknown>,
): { ok: true; input: SessionInput } | { ok: false; error: string } {
  const phaseId = typeof body.phase_id === 'string' ? body.phase_id : ''
  if (!UUID.test(phaseId)) return { ok: false, error: 'Pick a phase for this photo session.' }
  const kind = body.kind ?? 'progress'
  if (!isPhotoSessionKind(kind)) return { ok: false, error: 'Unknown session kind.' }
  let id: string | null = null
  if (body.id !== undefined && body.id !== null) {
    if (typeof body.id !== 'string' || !UUID.test(body.id)) return { ok: false, error: 'Invalid session id.' }
    id = body.id.toLowerCase()
  }
  let startedAt: string | null = null
  if (typeof body.started_at === 'string') {
    const t = new Date(body.started_at)
    const now = Date.now()
    if (Number.isNaN(t.getTime())) return { ok: false, error: 'started_at must be a time.' }
    // A phone clock a little ahead is clamped; a week-old queue is still accepted.
    if (t.getTime() < now - 30 * 86_400_000) return { ok: false, error: 'started_at is too old.' }
    startedAt = new Date(Math.min(t.getTime(), now)).toISOString()
  }
  return {
    ok: true,
    input: {
      phaseId,
      kind,
      notes: trimOrNull(body.notes, 5000) ?? null,
      weatherNote: trimOrNull(body.weather_note, 500) ?? null,
      id,
      startedAt,
      capturedOffline: body.captured_offline === true,
    },
  }
}

const SESSION_COLUMNS =
  'id, project_id, phase_id, kind, started_at, ended_at, notes, weather_note, created_by'

export async function startPhotoSession(
  db: Db,
  params: { companyId: string; projectId: string; actorId: string; input: SessionInput },
): Promise<Outcome<{ session: PhotoSessionRow; duplicate: boolean }>> {
  const { companyId, projectId, input } = params
  if (input.id) {
    const { data: existing } = await db
      .from('photo_session')
      .select(`${SESSION_COLUMNS}, company_id`)
      .eq('id', input.id)
      .maybeSingle()
    if (existing) {
      const { company_id, ...row } = existing
      if (company_id !== companyId || row.project_id !== projectId)
        return fail(409, 'That session id is already in use.')
      return { ok: true, session: row as PhotoSessionRow, duplicate: true }
    }
  }
  const { data: phase } = await db
    .from('phase')
    .select('id')
    .eq('id', input.phaseId)
    .eq('project_id', projectId)
    .eq('company_id', companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!phase) return fail(404, 'That phase is not on this project.')

  const { data, error } = await db
    .from('photo_session')
    .insert({
      ...(input.id ? { id: input.id } : {}),
      ...(input.startedAt ? { started_at: input.startedAt } : {}),
      company_id: companyId,
      project_id: projectId,
      phase_id: input.phaseId,
      kind: input.kind,
      notes: input.notes,
      weather_note: input.weatherNote,
      captured_offline: input.capturedOffline ?? false,
      created_by: params.actorId,
    })
    .select(SESSION_COLUMNS)
    .single()
  if (error?.code === '23505' && input.id) {
    const again = await loadPhotoSession(db, { companyId, sessionId: input.id })
    if (again) return { ok: true, session: again, duplicate: true }
  }
  if (error || !data) return dbError(error, 'Could not start the photo session.')
  return { ok: true, session: data as PhotoSessionRow, duplicate: false }
}

export async function loadPhotoSession(
  db: Db,
  params: { companyId: string; sessionId: string },
): Promise<PhotoSessionRow | null> {
  if (!UUID.test(params.sessionId)) return null
  const { data } = await db
    .from('photo_session')
    .select('id, project_id, phase_id, kind, started_at, ended_at, notes, weather_note, created_by')
    .eq('id', params.sessionId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  return (data as PhotoSessionRow | null) ?? null
}

export async function updatePhotoSession(
  db: Db,
  params: { companyId: string; sessionId: string; body: Record<string, unknown> },
): Promise<Outcome<{ session: PhotoSessionRow }>> {
  const session = await loadPhotoSession(db, params)
  if (!session) return fail(404, 'Photo session not found.')
  const patch: Database['public']['Tables']['photo_session']['Update'] = {}
  const notes = trimOrNull(params.body.notes, 5000)
  if (notes !== undefined) patch.notes = notes
  const weather = trimOrNull(params.body.weather_note, 500)
  if (weather !== undefined) patch.weather_note = weather
  if (params.body.end === true && !session.ended_at) patch.ended_at = new Date().toISOString()
  if (Object.keys(patch).length === 0) return { ok: true, session }
  const { data, error } = await db
    .from('photo_session')
    .update(patch)
    .eq('id', session.id)
    .eq('company_id', params.companyId)
    .select('id, project_id, phase_id, kind, started_at, ended_at, notes, weather_note, created_by')
    .single()
  if (error || !data) return dbError(error, 'Could not update the session.')
  return { ok: true, session: data as PhotoSessionRow }
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

function parseJpegDataUrl(v: unknown, max: number): Uint8Array | string {
  if (typeof v !== 'string') return 'Photo must be a JPEG image.'
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(v)
  if (!m) return 'Photo must be a JPEG image.'
  const bytes = new Uint8Array(Buffer.from(m[1]!, 'base64'))
  if (bytes.length < 100) return 'Photo is empty.'
  if (bytes.length > max) return 'Photo is too large.'
  return bytes
}

export interface UploadInput {
  clientUploadId: string
  photo: Uint8Array
  thumb: Uint8Array
  clientSha256: string
  capturedAt: string
  lat: number | null
  lon: number | null
  accuracy: number | null
  caption: string | null
  checklistLabel: string | null
}

export function parseUploadInput(
  body: Record<string, unknown>,
  now: Date = new Date(),
): { ok: true; input: UploadInput } | { ok: false; error: string } {
  const clientUploadId = typeof body.client_upload_id === 'string' ? body.client_upload_id : ''
  if (!UUID.test(clientUploadId)) return { ok: false, error: 'client_upload_id is required.' }
  const photo = parseJpegDataUrl(body.photo, MAX_PHOTO_BYTES)
  if (typeof photo === 'string') return { ok: false, error: photo }
  const thumb = parseJpegDataUrl(body.thumbnail, MAX_THUMB_BYTES)
  if (typeof thumb === 'string') return { ok: false, error: `Thumbnail: ${thumb}` }
  const clientSha256 = typeof body.sha256 === 'string' ? body.sha256.toLowerCase() : ''
  if (!/^[0-9a-f]{64}$/.test(clientSha256)) return { ok: false, error: 'sha256 is required.' }
  // The bytes arrived intact, or the phone retries (weak-signal truncation).
  if (sha256Hex(photo) !== clientSha256) {
    return { ok: false, error: 'The photo arrived damaged (hash mismatch). It will be resent.' }
  }

  const captured = typeof body.captured_at === 'string' ? new Date(body.captured_at) : null
  if (!captured || Number.isNaN(captured.getTime())) {
    return { ok: false, error: 'captured_at is required.' }
  }
  // A phone clock a little ahead is tolerated; a photo from the future is not.
  if (captured.getTime() > now.getTime() + 10 * 60 * 1000) {
    return { ok: false, error: 'captured_at is in the future.' }
  }

  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
  let lat = num(body.lat)
  let lon = num(body.lon)
  let accuracy = num(body.accuracy_m)
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    lat = null
    lon = null
    accuracy = null
  }
  if (accuracy !== null && accuracy < 0) accuracy = null

  return {
    ok: true,
    input: {
      clientUploadId,
      photo,
      thumb,
      clientSha256,
      capturedAt: captured.toISOString(),
      lat: lat === null ? null : Math.round(lat * 1e6) / 1e6,
      lon: lon === null ? null : Math.round(lon * 1e6) / 1e6,
      accuracy: accuracy === null ? null : Math.round(accuracy * 100) / 100,
      caption: trimOrNull(body.caption, 1000) ?? null,
      checklistLabel: trimOrNull(body.checklist_label, 200) ?? null,
    },
  }
}

const PHOTO_COLUMNS =
  'id, session_id, captured_at, caption, checklist_label, internal_only, sort_order, sha256, width, height, device_lat'

type PhotoSelect = Omit<PhotoRow, 'has_location'> & { device_lat: number | null }

function toPhotoRow({ device_lat, ...p }: PhotoSelect): PhotoRow {
  return { ...p, has_location: device_lat !== null }
}

async function findByUploadId(db: Db, companyId: string, clientUploadId: string) {
  const { data } = await db
    .from('photo')
    .select(PHOTO_COLUMNS)
    .eq('company_id', companyId)
    .eq('client_upload_id', clientUploadId)
    .maybeSingle()
  return (data as PhotoSelect | null) ?? null
}

async function putObject(db: Db, path: string, bytes: Uint8Array): Promise<string | null> {
  const { error } = await db.storage
    .from(PROJECT_PHOTOS_BUCKET)
    .upload(path, bytes, { contentType: 'image/jpeg', upsert: false })
  if (!error) return null
  // A retry after the object landed but the row did not: the path is derived
  // from the client upload id, so an existing object is this same photo.
  if (/exists|duplicate/i.test(error.message)) return null
  return error.message
}

/**
 * Store one photo. Idempotent on client_upload_id: a retry after a dropped
 * response returns the photo already stored instead of a duplicate.
 */
export async function uploadPhoto(
  db: Db,
  params: { companyId: string; actorId: string; sessionId: string; input: UploadInput },
): Promise<Outcome<{ photo: PhotoRow; duplicate: boolean }>> {
  const { companyId, input } = params
  const session = await loadPhotoSession(db, { companyId, sessionId: params.sessionId })
  if (!session) return fail(404, 'Photo session not found.')

  const existing = await findByUploadId(db, companyId, input.clientUploadId)
  if (existing) {
    if (existing.session_id !== session.id)
      return fail(409, 'That upload id belongs to another session.')
    return { ok: true, photo: toPhotoRow(existing), duplicate: true }
  }

  const stored = stripJpegMetadata(input.photo)
  if (!stored) return fail(400, 'Photo is not a readable JPEG.')
  const thumb = stripJpegMetadata(input.thumb)
  if (!thumb) return fail(400, 'Thumbnail is not a readable JPEG.')
  const dims = jpegDimensions(stored)

  const base = `${companyId}/${session.project_id}/${session.id}/${input.clientUploadId.toLowerCase()}`
  const storagePath = `${base}.jpg`
  const thumbnailPath = `${base}.thumb.jpg`
  const putErr =
    (await putObject(db, storagePath, stored)) ?? (await putObject(db, thumbnailPath, thumb))
  if (putErr) return fail(502, `Photo upload failed: ${putErr}`)

  const { count } = await db
    .from('photo')
    .select('id', { count: 'exact', head: true })
    .eq('company_id', companyId)
    .eq('session_id', session.id)

  const { data, error } = await db
    .from('photo')
    .insert({
      company_id: companyId,
      session_id: session.id,
      storage_path: storagePath,
      thumbnail_path: thumbnailPath,
      captured_at: input.capturedAt,
      device_lat: input.lat,
      device_lon: input.lon,
      device_accuracy_m: input.accuracy,
      caption: input.caption,
      checklist_label: input.checklistLabel,
      sort_order: count ?? 0,
      sha256: sha256Hex(stored),
      byte_size: stored.length,
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      internal_only: defaultInternalOnly(session.kind),
      client_upload_id: input.clientUploadId,
      created_by: params.actorId,
    })
    .select(PHOTO_COLUMNS)
    .single()
  if (error?.code === '23505') {
    // Two copies of the same upload raced; the other one won.
    const again = await findByUploadId(db, companyId, input.clientUploadId)
    if (again) return { ok: true, photo: toPhotoRow(again), duplicate: true }
  }
  if (error || !data) return dbError(error, 'Could not save the photo.')
  return { ok: true, photo: toPhotoRow(data as PhotoSelect), duplicate: false }
}

// ---------------------------------------------------------------------------
// Edit / delete / read
// ---------------------------------------------------------------------------

export async function updatePhoto(
  db: Db,
  params: { companyId: string; photoId: string; body: Record<string, unknown>; canManage: boolean },
): Promise<Outcome<{ photo: PhotoRow }>> {
  if (!UUID.test(params.photoId)) return fail(404, 'Photo not found.')
  const patch: Database['public']['Tables']['photo']['Update'] = {}
  const caption = trimOrNull(params.body.caption, 1000)
  if (caption !== undefined) patch.caption = caption
  if (typeof params.body.internal_only === 'boolean') {
    // What a client may see is an office decision.
    if (!params.canManage) return fail(403, 'Only an owner or admin can change what is shared.')
    patch.internal_only = params.body.internal_only
  }
  if (Object.keys(patch).length === 0) return fail(400, 'Nothing to change.')
  const { data, error } = await db
    .from('photo')
    .update(patch)
    .eq('id', params.photoId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .select(PHOTO_COLUMNS)
    .maybeSingle()
  if (error) return dbError(error, 'Could not update the photo.')
  if (!data) return fail(404, 'Photo not found.')
  return { ok: true, photo: toPhotoRow(data as PhotoSelect) }
}

/** Soft delete. The stored bytes stay: a photo already shown to a client is a record. */
export async function deletePhoto(
  db: Db,
  params: { companyId: string; photoId: string; actorId: string },
): Promise<Outcome<object>> {
  if (!UUID.test(params.photoId)) return fail(404, 'Photo not found.')
  const { data, error } = await db
    .from('photo')
    .update({ deleted_at: new Date().toISOString(), deleted_by: params.actorId })
    .eq('id', params.photoId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .select('id')
  if (error) return dbError(error, 'Could not delete the photo.')
  if (!data || data.length === 0) return fail(404, 'Photo not found.')
  return { ok: true }
}

async function download(db: Db, path: string): Promise<Buffer | null> {
  const { data, error } = await db.storage.from(PROJECT_PHOTOS_BUCKET).download(path)
  if (error || !data) return null
  return Buffer.from(await data.arrayBuffer())
}

export async function readPhotoBytes(
  db: Db,
  params: { companyId: string; photoId: string; size: 'thumb' | 'full' },
): Promise<Buffer | null> {
  if (!UUID.test(params.photoId)) return null
  const { data } = await db
    .from('photo')
    .select('storage_path, thumbnail_path')
    .eq('id', params.photoId)
    .eq('company_id', params.companyId)
    .is('deleted_at', null)
    .maybeSingle()
  if (!data) return null
  return download(db, params.size === 'thumb' ? data.thumbnail_path : data.storage_path)
}

// ---------------------------------------------------------------------------
// Checklists (owner/admin edit)
// ---------------------------------------------------------------------------

export function parseChecklistBody(
  body: Record<string, unknown>,
): { ok: true; phaseName: string; labels: string[] } | { ok: false; error: string } {
  const phaseName = typeof body.phase_name === 'string' ? body.phase_name.trim() : ''
  if (!phaseName || phaseName.length > 200) return { ok: false, error: 'phase_name is required.' }
  if (!Array.isArray(body.labels)) return { ok: false, error: 'labels must be a list.' }
  const labels: string[] = []
  for (const l of body.labels) {
    if (typeof l !== 'string') return { ok: false, error: 'Each shot must be text.' }
    const t = l.trim()
    if (!t) continue
    if (t.length > 200)
      return { ok: false, error: 'A shot description is limited to 200 characters.' }
    if (!labels.includes(t)) labels.push(t)
  }
  if (labels.length > 30) return { ok: false, error: 'A phase can have at most 30 shots.' }
  return { ok: true, phaseName, labels }
}

/** Replace one phase's shot list. Old items are soft-deleted, never rewritten. */
export async function saveChecklist(
  db: Db,
  params: { companyId: string; actorId: string; phaseName: string; labels: string[] },
): Promise<Outcome<{ checklist: ChecklistItem[] }>> {
  const current = await loadChecklist(db, params)
  if (!current.ok) return current
  const key = params.phaseName.toLowerCase()
  const old = current.checklist.filter((i) => i.phase_name.trim().toLowerCase() === key)
  if (old.length > 0) {
    const { error } = await db
      .from('photo_checklist_item')
      .update({ deleted_at: new Date().toISOString(), deleted_by: params.actorId })
      .eq('company_id', params.companyId)
      .in(
        'id',
        old.map((i) => i.id),
      )
    if (error) return dbError(error, 'Could not save the checklist.')
  }
  if (params.labels.length > 0) {
    const { error } = await db.from('photo_checklist_item').insert(
      params.labels.map((label, i) => ({
        company_id: params.companyId,
        phase_name: params.phaseName,
        label,
        sort_order: i,
        created_by: params.actorId,
      })),
    )
    if (error) return dbError(error, 'Could not save the checklist.')
  }
  return loadChecklist(db, params)
}

// ---------------------------------------------------------------------------
// Shared sets
// ---------------------------------------------------------------------------

export interface PhotoSetInput {
  title: string
  photoIds: string[]
  allowInternal: string[]
  includeLocation: boolean
  expiresInDays: number
}

export function parsePhotoSetInput(
  body: Record<string, unknown>,
): { ok: true; input: PhotoSetInput } | { ok: false; error: string } {
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  if (!title || title.length > 200) return { ok: false, error: 'Give the set a title.' }
  const ids = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : []
  const photoIds = [...new Set(ids(body.photo_ids))]
  if (photoIds.length === 0) return { ok: false, error: 'Pick at least one photo.' }
  const days =
    typeof body.expires_in_days === 'number' && body.expires_in_days > 0
      ? Math.min(365, Math.floor(body.expires_in_days))
      : DEFAULT_SHARE_EXPIRY_DAYS
  return {
    ok: true,
    input: {
      title,
      photoIds,
      allowInternal: ids(body.allow_internal_ids),
      includeLocation: body.include_location === true,
      expiresInDays: days,
    },
  }
}

export async function createPhotoSet(
  db: Db,
  params: { companyId: string; projectId: string; actorId: string; input: PhotoSetInput },
): Promise<Outcome<{ setId: string; linkId: string; rawToken: string }>> {
  const { rawToken, tokenHash } = generateShareToken()
  const expiresAt = new Date(Date.now() + params.input.expiresInDays * 86_400_000).toISOString()
  const { data, error } = await db.rpc('create_photo_set', {
    p_company_id: params.companyId,
    p_project_id: params.projectId,
    p_actor: params.actorId,
    p_title: params.input.title,
    p_photo_ids: params.input.photoIds,
    p_allow_internal: params.input.allowInternal,
    p_include_location: params.input.includeLocation,
    p_token_hash: tokenHash,
    p_expires_at: expiresAt,
  })
  if (error || !data) return dbError(error, 'Could not create the shared set.')
  const link = data as unknown as { id: string; photo_set_id: string }
  return { ok: true, setId: link.photo_set_id, linkId: link.id, rawToken }
}

// ---------------------------------------------------------------------------
// Public view (no session — the token is the authorization)
// ---------------------------------------------------------------------------

export interface PublicPhoto {
  id: string
  caption: string | null
  capturedAt: string
  phaseName: string
  kind: PhotoSessionKind
  width: number | null
  height: number | null
  /** Present only when the contractor opted the set into sharing location. */
  location: { lat: number; lon: number } | null
}

export interface PublicPhotoSet {
  title: string
  companyName: string
  companyPhone: string | null
  companyEmail: string | null
  projectTitle: string
  photos: PublicPhoto[]
}

export type PhotoSetLookup =
  | { kind: 'not_photo_set' }
  | { kind: 'inactive'; status: 'expired' | 'revoked'; companyId: string }
  | { kind: 'active'; set: PublicPhotoSet }

/** Is this token a photo-set link? Read-only; counts nothing. */
export async function isPhotoSetToken(db: Db, rawToken: string): Promise<boolean> {
  const { data } = await db
    .from('share_link')
    .select('photo_set_id')
    .eq('token_hash', hashShareToken(rawToken))
    .maybeSingle()
  return !!data?.photo_set_id
}

/** Resolve a photo-set link, counting the view (Law 7: access logged). */
export async function openPublicPhotoSet(
  db: Db,
  rawToken: string,
  access?: AccessLogInput,
): Promise<PhotoSetLookup> {
  const { data: link } = await db
    .from('share_link')
    .select('id, company_id, photo_set_id')
    .eq('token_hash', hashShareToken(rawToken))
    .maybeSingle()
  if (!link?.photo_set_id) return { kind: 'not_photo_set' }

  const view = await recordShareLinkView(db, rawToken, access)
  if (view.status === 'expired' || view.status === 'revoked') {
    return { kind: 'inactive', status: view.status, companyId: link.company_id }
  }
  if (view.status !== 'active') return { kind: 'not_photo_set' }

  const set = await loadPublicSet(db, { companyId: link.company_id, setId: link.photo_set_id })
  if (!set) return { kind: 'not_photo_set' }
  return { kind: 'active', set }
}

async function loadPublicSet(
  db: Db,
  params: { companyId: string; setId: string },
): Promise<PublicPhotoSet | null> {
  const { data: set } = await db
    .from('photo_set')
    .select(
      'id, title, include_location, project:project_id ( title ), company:company_id ( name, legal_name, phone, email )',
    )
    .eq('id', params.setId)
    .eq('company_id', params.companyId)
    .maybeSingle()
  if (!set) return null
  // Flat reads joined here: photo → session and session → phase are composite
  // (tenant-pinned) foreign keys, which PostgREST will not embed by one column.
  const { data: items, error: itemsErr } = await db
    .from('photo_set_item')
    .select('photo_id, sort_order')
    .eq('photo_set_id', set.id)
    .eq('company_id', params.companyId)
    .order('sort_order')
  if (itemsErr) throw new Error(`Failed to load shared photos: ${itemsErr.message}`)
  const photoIds = (items ?? []).map((i) => i.photo_id)
  const { data: photoRows, error: photoErr } = photoIds.length
    ? await db
        .from('photo')
        .select(
          'id, session_id, caption, captured_at, width, height, device_lat, device_lon, deleted_at',
        )
        .eq('company_id', params.companyId)
        .in('id', photoIds)
    : { data: [], error: null }
  if (photoErr) throw new Error(`Failed to load shared photos: ${photoErr.message}`)
  const sessionIds = [...new Set((photoRows ?? []).map((p) => p.session_id))]
  const { data: sessionRows } = sessionIds.length
    ? await db
        .from('photo_session')
        .select('id, kind, phase_id')
        .eq('company_id', params.companyId)
        .in('id', sessionIds)
    : { data: [] }
  const phaseIds = [...new Set((sessionRows ?? []).map((s) => s.phase_id))]
  const { data: phaseRows } = phaseIds.length
    ? await db
        .from('phase')
        .select('id, name')
        .eq('company_id', params.companyId)
        .in('id', phaseIds)
    : { data: [] }
  const byPhoto = new Map((photoRows ?? []).map((p) => [p.id, p] as const))
  const bySession = new Map((sessionRows ?? []).map((x) => [x.id, x] as const))
  const phaseName = new Map((phaseRows ?? []).map((x) => [x.id, x.name] as const))

  const photos: PublicPhoto[] = []
  for (const it of items ?? []) {
    const p = byPhoto.get(it.photo_id)
    // A photo the contractor deleted after sharing drops out of the view.
    if (!p || p.deleted_at) continue
    const sess = bySession.get(p.session_id)
    photos.push({
      id: p.id,
      caption: p.caption,
      capturedAt: p.captured_at,
      phaseName: (sess && phaseName.get(sess.phase_id)) ?? '',
      kind: (sess?.kind as PhotoSessionKind | undefined) ?? 'progress',
      width: p.width,
      height: p.height,
      location:
        set.include_location && p.device_lat !== null && p.device_lon !== null
          ? { lat: Number(p.device_lat), lon: Number(p.device_lon) }
          : null,
    })
  }
  const company = set.company as unknown as {
    name: string
    legal_name: string | null
    phone: string | null
    email: string | null
  } | null
  const project = set.project as unknown as { title: string } | null
  return {
    title: set.title,
    companyName: company?.legal_name || company?.name || '',
    companyPhone: company?.phone ?? null,
    companyEmail: company?.email ?? null,
    projectTitle: project?.title ?? '',
    photos,
  }
}

/**
 * Bytes for one photo of an ACTIVE photo-set link. Does not count a view
 * (one page would otherwise read as thirty visits); the page load did.
 */
export async function readPublicPhotoBytes(
  db: Db,
  params: { rawToken: string; photoId: string; size: 'thumb' | 'full' },
): Promise<Buffer | null> {
  if (!UUID.test(params.photoId)) return null
  const { data: link } = await db
    .from('share_link')
    .select('company_id, photo_set_id, revoked_at, expires_at')
    .eq('token_hash', hashShareToken(params.rawToken))
    .maybeSingle()
  if (!link?.photo_set_id || link.revoked_at) return null
  if (new Date(link.expires_at).getTime() <= Date.now()) return null
  const { data: item } = await db
    .from('photo_set_item')
    .select('photo:photo_id ( storage_path, thumbnail_path, deleted_at )')
    .eq('photo_set_id', link.photo_set_id)
    .eq('photo_id', params.photoId)
    .eq('company_id', link.company_id)
    .maybeSingle()
  const photo = item?.photo as unknown as {
    storage_path: string
    thumbnail_path: string
    deleted_at: string | null
  } | null
  if (!photo || photo.deleted_at) return null
  return download(db, params.size === 'thumb' ? photo.thumbnail_path : photo.storage_path)
}
