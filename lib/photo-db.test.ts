/**
 * C16 acceptance against the live project — photo sessions, guided capture,
 * shareable sets.
 *
 * HOW TO RUN
 *   npm run test:photos
 *
 * Seeds BOTH tenants (CLAUDE.md). Tenant A runs everything: checklists seed
 * once; a session must name a phase of its own project; uploads verify the
 * phone's hash, strip EXIF/GPS from the stored bytes, hash what is stored and
 * are idempotent on retry; a photo's evidence columns refuse change; issue
 * photos start internal-only and a shared set refuses them unless chosen; the
 * public view counts a visit and hides location unless opted in; revocation
 * stops the bytes; and a photo-set token never reaches signing. Tenant B
 * proves the server paths and Storage RLS refuse cross-company access.
 *
 * Teardown is in foreign-key order and THROWS on anything left behind:
 *   storage objects → photos/sets/links (purge_project_photos) → change orders
 *   → audit → phases (purge_project_phases) → checklists → estimates →
 *   project/property/client → users → company
 */

import { createHash, randomUUID } from 'node:crypto'
import type { NextApiRequest } from 'next'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { AuthUser } from './auth-server'
import { passWorkGate } from './phase-server'
import {
  PROJECT_PHOTOS_BUCKET,
  createPhotoSet,
  isPhotoSetToken,
  listChecklist,
  loadPhotoBoard,
  openPublicPhotoSet,
  parseUploadInput,
  readPhotoBytes,
  readPublicPhotoBytes,
  saveChecklist,
  startPhotoSession,
  updatePhoto,
  uploadPhoto,
} from './photo-server'
import { hasExif } from './photo'
import { lookupShareLink } from './signature-server'
import { resolveShareLink, revokeShareLink } from './share-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

if (!SUPABASE_URL || !SERVICE_KEY || !ANON_KEY) {
  console.warn('[photo-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `c16-${Date.now()}`
  const PASSWORD = `pw-${randomUUID()}`

  interface Tenant {
    companyId: string
    projectId: string
    phases: Record<string, string>
    owner: AuthUser
    crew: AuthUser
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  const userIds: string[] = []
  const storedPaths: string[] = []

  function seg(marker: number, payload: number[]): number[] {
    const len = payload.length + 2
    return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload]
  }
  const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0))
  /** A small JPEG carrying an EXIF block with GPS text, padded past 100 bytes. */
  function jpeg(seed: number): Uint8Array {
    return new Uint8Array([
      0xff,
      0xd8,
      ...seg(0xe0, [...ascii('JFIF'), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
      ...seg(0xe1, [
        ...ascii('Exif'),
        0,
        0,
        ...ascii('GPSLatitude=44.977753;GPSLongitude=-93.265'),
      ]),
      ...seg(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0]),
      ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
      ...Array.from({ length: 120 }, (_, i) => (i * 7 + seed) & 0x7f),
      0xff,
      0xd9,
    ])
  }
  const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
  const dataUrl = (b: Uint8Array) => `data:image/jpeg;base64,${Buffer.from(b).toString('base64')}`

  function uploadBody(seed: number, extra: Record<string, unknown> = {}) {
    const photo = jpeg(seed)
    return {
      client_upload_id: randomUUID(),
      photo: dataUrl(photo),
      thumbnail: dataUrl(jpeg(seed + 1)),
      sha256: sha(photo),
      captured_at: new Date(Date.now() - 60_000).toISOString(),
      lat: 44.977753,
      lon: -93.265011,
      accuracy_m: 8.5,
      ...extra,
    }
  }

  async function makeUser(
    companyId: string,
    role: 'owner' | 'crew',
    label: string,
  ): Promise<AuthUser> {
    const email = `${TAG}-${label}-${role}@example.com`
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      app_metadata: { company_id: companyId, role },
    })
    expect(error, error?.message).toBeNull()
    const id = data.user!.id
    userIds.push(id)
    const { error: auErr } = await admin
      .from('app_user')
      .insert({ id, company_id: companyId, role, full_name: `${label} ${role}` })
    expect(auErr, auErr?.message).toBeNull()
    return { id, companyId, role, email }
  }

  async function seed(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company } = await admin
      .from('company')
      .insert({ name: `${TAG}-${label}` })
      .select()
      .single()
    const companyId = company!.id
    const owner = await makeUser(companyId, 'owner', label)
    const crew = await makeUser(companyId, 'crew', label)
    const { data: client } = await admin
      .from('client')
      .insert({ company_id: companyId, name: `${TAG} ${label} Owner` })
      .select()
      .single()
    const { data: property } = await admin
      .from('property')
      .insert({ company_id: companyId, client_id: client!.id, address_line1: '16 Photo Ln' })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({ company_id: companyId, property_id: property!.id, title: `${TAG} ${label} job` })
      .select()
      .single()
    const phases: Record<string, string> = {}
    for (const [i, name] of ['Demo', 'Water barrier', 'Siding'].entries()) {
      const { data, error } = await admin
        .from('phase')
        .insert({ company_id: companyId, project_id: project!.id, name, sort_order: i })
        .select('id')
        .single()
      expect(error, error?.message).toBeNull()
      phases[name] = data!.id
    }
    return { companyId, projectId: project!.id, phases, owner, crew }
  }

  const fakeReq = (body: Record<string, unknown>) =>
    ({
      body,
      headers: { 'user-agent': 'vitest C16', 'x-forwarded-for': '203.0.113.16' },
      socket: {},
    }) as unknown as NextApiRequest

  async function session(
    tn: Tenant,
    phase: string,
    kind: 'progress' | 'issue' | 'before' = 'progress',
  ) {
    const s = await startPhotoSession(admin, {
      companyId: tn.companyId,
      projectId: tn.projectId,
      actorId: tn.crew.id,
      input: { phaseId: tn.phases[phase]!, kind, notes: null, weatherNote: '41°F, overcast' },
    })
    expect(s.ok, s.ok ? '' : s.error).toBe(true)
    if (!s.ok) throw new Error(s.error)
    return s.session
  }

  async function upload(tn: Tenant, sessionId: string, body: Record<string, unknown>) {
    const parsed = parseUploadInput(body)
    expect(parsed.ok, parsed.ok ? '' : parsed.error).toBe(true)
    if (!parsed.ok) throw new Error(parsed.error)
    const out = await uploadPhoto(admin, {
      companyId: tn.companyId,
      actorId: tn.crew.id,
      sessionId,
      input: parsed.input,
    })
    if (out.ok) {
      const { data } = await admin
        .from('photo')
        .select('storage_path, thumbnail_path')
        .eq('id', out.photo.id)
        .single()
      if (data) storedPaths.push(data.storage_path, data.thumbnail_path)
    }
    return out
  }

  beforeAll(async () => {
    t.A = await seed('A')
    t.B = await seed('B')
  })

  afterAll(async () => {
    const failures: string[] = []
    const fail = (label: string, r: { error: { message: string } | null }) => {
      if (r.error) failures.push(`${label}: ${r.error.message}`)
    }
    const seeded = Object.values(t).filter(Boolean) as Tenant[]
    // Every object under each tenant's folder, not just the ones this run recorded.
    for (const s of seeded) {
      const { data: rows } = await admin
        .from('photo')
        .select('storage_path, thumbnail_path')
        .eq('company_id', s.companyId)
      for (const r of rows ?? []) storedPaths.push(r.storage_path, r.thumbnail_path)
    }
    const unique = [...new Set(storedPaths)]
    if (unique.length) {
      const { error } = await admin.storage.from(PROJECT_PHOTOS_BUCKET).remove(unique)
      if (error) failures.push(`storage remove: ${error.message}`)
    }
    for (const s of seeded) {
      const { data: projects } = await admin
        .from('project')
        .select('id')
        .eq('company_id', s.companyId)
      for (const p of projects ?? [])
        fail(
          'purge_project_photos',
          await admin.rpc('purge_project_photos', { p_project_id: p.id }),
        )
      const { data: cos } = await admin
        .from('change_order')
        .select('id')
        .eq('company_id', s.companyId)
      for (const c of cos ?? [])
        fail('purge_change_order', await admin.rpc('purge_change_order', { p_id: c.id }))
      fail(
        'purge_company_audit',
        await admin.rpc('purge_company_audit', { p_company_id: s.companyId }),
      )
      for (const p of projects ?? [])
        fail(
          'purge_project_phases',
          await admin.rpc('purge_project_phases', { p_project_id: p.id }),
        )
      fail(
        'photo_checklist_item',
        await admin.from('photo_checklist_item').delete().eq('company_id', s.companyId),
      )
      fail(
        'retire estimates',
        await admin
          .from('estimate')
          .update({ deleted_at: new Date().toISOString() })
          .eq('company_id', s.companyId),
      )
      fail('estimates', await admin.from('estimate').delete().eq('company_id', s.companyId))
      for (const table of ['project', 'property', 'client', 'app_user'] as const) {
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
      }
    }
    for (const id of userIds) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of seeded)
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
    for (const s of seeded) {
      for (const table of [
        'photo',
        'photo_session',
        'photo_set',
        'photo_checklist_item',
        'share_link',
      ] as const) {
        const { count } = await admin
          .from(table)
          .select('id', { count: 'exact', head: true })
          .eq('company_id', s.companyId)
        if (count) failures.push(`${table} rows left for ${s.companyId}`)
      }
      const { data: objs } = await admin.storage
        .from(PROJECT_PHOTOS_BUCKET)
        .list(s.companyId, { limit: 10 })
      if (objs && objs.length) failures.push(`storage objects left under ${s.companyId}`)
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[photo-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  describe('checklists', () => {
    it('seeds the exterior shot lists once, and a phase list can be replaced', async () => {
      const first = await listChecklist(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
      })
      expect(first.ok).toBe(true)
      if (!first.ok) return
      const water = first.checklist.filter((c) => c.phase_name === 'Water barrier')
      expect(water.map((c) => c.label)).toEqual([
        'Overlap at seams',
        'Flashing at penetrations',
        'Tie-in at windows and doors',
        'Taped corners',
      ])
      const again = await listChecklist(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
      })
      expect(again.ok && again.checklist.length).toBe(first.checklist.length)

      const saved = await saveChecklist(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        phaseName: 'Water barrier',
        labels: ['Overlap at seams', 'Window tape'],
      })
      expect(saved.ok).toBe(true)
      if (!saved.ok) return
      expect(
        saved.checklist.filter((c) => c.phase_name === 'Water barrier').map((c) => c.label),
      ).toEqual(['Overlap at seams', 'Window tape'])
      // Replaced, not rewritten: the old rows are soft-deleted, still there.
      const { count } = await admin
        .from('photo_checklist_item')
        .select('id', { count: 'exact', head: true })
        .eq('company_id', t.A!.companyId)
        .eq('phase_name', 'Water barrier')
        .not('deleted_at', 'is', null)
      expect(count).toBe(4)
    })
  })

  const ids: Record<string, string> = {}

  describe('sessions and uploads', () => {
    it('refuses a phase from another project or company', async () => {
      const cross = await startPhotoSession(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.crew.id,
        input: { phaseId: t.B!.phases.Siding!, kind: 'progress', notes: null, weatherNote: null },
      })
      expect(cross.ok).toBe(false)
      if (!cross.ok) expect(cross.status).toBe(404)
      // And the database refuses it even if a server path forgot to check.
      const { error } = await admin.from('photo_session').insert({
        company_id: t.A!.companyId,
        project_id: t.A!.projectId,
        phase_id: t.B!.phases.Siding!,
      })
      expect(error?.code).toBe('23503')
    })

    it('stores a photo without EXIF/GPS, hashes the stored bytes, and keeps location internally', async () => {
      const s = await session(t.A!, 'Water barrier')
      ids.session = s.id
      const body = uploadBody(1, { checklist_label: 'Overlap at seams', caption: 'North wall' })
      const out = await upload(t.A!, s.id, body)
      expect(out.ok, out.ok ? '' : out.error).toBe(true)
      if (!out.ok) return
      ids.photo = out.photo.id
      expect(out.duplicate).toBe(false)
      expect(out.photo.internal_only).toBe(false)
      expect(out.photo.has_location).toBe(true)
      expect(out.photo.width).toBe(640)
      expect(out.photo.height).toBe(480)

      const bytes = await readPhotoBytes(admin, {
        companyId: t.A!.companyId,
        photoId: out.photo.id,
        size: 'full',
      })
      expect(bytes).not.toBeNull()
      const stored = new Uint8Array(bytes!)
      expect(hasExif(jpeg(1))).toBe(true)
      expect(hasExif(stored)).toBe(false)
      expect(Buffer.from(stored).toString('latin1')).not.toContain('GPSLatitude')
      expect(out.photo.sha256).toBe(sha(stored))
      expect(out.photo.sha256).not.toBe(body.sha256)

      const { data: row } = await admin
        .from('photo')
        .select('device_lat, device_lon, device_accuracy_m, checklist_label, storage_path')
        .eq('id', out.photo.id)
        .single()
      expect(Number(row!.device_lat)).toBeCloseTo(44.977753, 6)
      expect(Number(row!.device_lon)).toBeCloseTo(-93.265011, 6)
      expect(row!.checklist_label).toBe('Overlap at seams')
      expect(row!.storage_path.startsWith(`${t.A!.companyId}/${t.A!.projectId}/${s.id}/`)).toBe(
        true,
      )
    })

    it('is idempotent: a retried upload returns the same photo, not a second one', async () => {
      const body = uploadBody(2)
      const first = await upload(t.A!, ids.session!, body)
      const second = await upload(t.A!, ids.session!, body)
      expect(first.ok && second.ok).toBe(true)
      if (!first.ok || !second.ok) return
      expect(second.duplicate).toBe(true)
      expect(second.photo.id).toBe(first.photo.id)
      const { count } = await admin
        .from('photo')
        .select('id', { count: 'exact', head: true })
        .eq('session_id', ids.session!)
      expect(count).toBe(2)
    })

    it('takes thirty photos in a session, in order, each stored once', async () => {
      const s = await session(t.A!, 'Siding')
      ids.bulk = s.id
      const bodies = Array.from({ length: 30 }, (_, i) => uploadBody(100 + i))
      // Two at a time, like the phone's queue; then every one retried once.
      for (let i = 0; i < bodies.length; i += 2) {
        const outs = await Promise.all(bodies.slice(i, i + 2).map((b) => upload(t.A!, s.id, b)))
        for (const o of outs) expect(o.ok, o.ok ? '' : o.error).toBe(true)
      }
      const retries = await Promise.all(bodies.slice(0, 5).map((b) => upload(t.A!, s.id, b)))
      for (const r of retries) expect(r.ok && r.duplicate).toBe(true)
      const { data } = await admin.from('photo').select('sha256').eq('session_id', s.id)
      expect(data).toHaveLength(30)
      expect(new Set(data!.map((p) => p.sha256)).size).toBe(30)
    })

    it('refuses a damaged upload, a future capture time and a non-JPEG', () => {
      const bad = uploadBody(3, { sha256: 'f'.repeat(64) })
      const r1 = parseUploadInput(bad)
      expect(r1.ok).toBe(false)
      if (!r1.ok) expect(r1.error).toMatch(/hash mismatch/)
      const r2 = parseUploadInput(
        uploadBody(4, { captured_at: new Date(Date.now() + 3_600_000).toISOString() }),
      )
      expect(r2.ok).toBe(false)
      const r3 = parseUploadInput(uploadBody(5, { photo: 'data:image/png;base64,AAAA' }))
      expect(r3.ok).toBe(false)
    })

    it("refuses to change a photo's evidence, allows a caption", async () => {
      const { error } = await admin
        .from('photo')
        .update({ sha256: 'a'.repeat(64) })
        .eq('id', ids.photo!)
      expect(error?.code).toBe('42501')
      const moved = await admin
        .from('photo')
        .update({ captured_at: new Date().toISOString() })
        .eq('id', ids.photo!)
      expect(moved.error?.code).toBe('42501')
      const cap = await updatePhoto(admin, {
        companyId: t.A!.companyId,
        photoId: ids.photo!,
        body: { caption: 'North wall, lapped 6"' },
        canManage: false,
      })
      expect(cap.ok).toBe(true)
      const crewShare = await updatePhoto(admin, {
        companyId: t.A!.companyId,
        photoId: ids.photo!,
        body: { internal_only: true },
        canManage: false,
      })
      expect(crewShare.ok).toBe(false)
      if (!crewShare.ok) expect(crewShare.status).toBe(403)
    })
  })

  describe('shared sets', () => {
    let rawToken = ''
    let linkId = ''

    it('starts issue photos internal-only and refuses them in a set unless chosen', async () => {
      const s = await session(t.A!, 'Demo', 'issue')
      const out = await upload(t.A!, s.id, uploadBody(7))
      expect(out.ok).toBe(true)
      if (!out.ok) return
      ids.internal = out.photo.id
      expect(out.photo.internal_only).toBe(true)

      const refused = await createPhotoSet(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.owner.id,
        input: {
          title: 'Week 1',
          photoIds: [ids.photo!, ids.internal!],
          allowInternal: [],
          includeLocation: false,
          expiresInDays: 30,
        },
      })
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.error).toMatch(/internal-only/)

      const created = await createPhotoSet(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.owner.id,
        input: {
          title: 'Week 1',
          photoIds: [ids.photo!],
          allowInternal: [],
          includeLocation: false,
          expiresInDays: 30,
        },
      })
      expect(created.ok, created.ok ? '' : created.error).toBe(true)
      if (!created.ok) return
      rawToken = created.rawToken
      linkId = created.linkId
    })

    it("refuses another company's photo in a set", async () => {
      const sB = await session(t.B!, 'Siding')
      const outB = await upload(t.B!, sB.id, uploadBody(9))
      expect(outB.ok).toBe(true)
      if (!outB.ok) return
      ids.photoB = outB.photo.id
      const cross = await createPhotoSet(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.owner.id,
        input: {
          title: 'Sneaky',
          photoIds: [ids.photo!, outB.photo.id],
          allowInternal: [],
          includeLocation: false,
          expiresInDays: 30,
        },
      })
      expect(cross.ok).toBe(false)
    })

    it('shows the client the set, counts the visit, and hides location', async () => {
      expect(await isPhotoSetToken(admin, rawToken)).toBe(true)
      const opened = await openPublicPhotoSet(admin, rawToken, {
        ip: '198.51.100.16',
        userAgent: 'client phone',
        referer: null,
      })
      expect(opened.kind).toBe('active')
      if (opened.kind !== 'active') return
      expect(opened.set.title).toBe('Week 1')
      expect(opened.set.photos.map((p) => p.id)).toEqual([ids.photo])
      expect(opened.set.photos[0]!.phaseName).toBe('Water barrier')
      expect(opened.set.photos[0]!.location).toBeNull()
      expect(JSON.stringify(opened.set)).not.toMatch(/44\.97|93\.26/)

      const { data: link } = await admin
        .from('share_link')
        .select('view_count')
        .eq('id', linkId)
        .single()
      expect(link!.view_count).toBe(1)
      const { count } = await admin
        .from('share_link_access')
        .select('id', { count: 'exact', head: true })
        .eq('share_link_id', linkId)
      expect(count).toBe(1)

      const bytes = await readPublicPhotoBytes(admin, {
        rawToken,
        photoId: ids.photo!,
        size: 'full',
      })
      expect(bytes).not.toBeNull()
      expect(hasExif(new Uint8Array(bytes!))).toBe(false)
      // A photo of the same company that is NOT in the set is not served.
      expect(
        await readPublicPhotoBytes(admin, { rawToken, photoId: ids.internal!, size: 'thumb' }),
      ).toBeNull()
    })

    it('shows location only when the contractor opted in', async () => {
      const created = await createPhotoSet(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.owner.id,
        input: {
          title: 'With map',
          photoIds: [ids.photo!, ids.internal!],
          allowInternal: [ids.internal!],
          includeLocation: true,
          expiresInDays: 30,
        },
      })
      expect(created.ok).toBe(true)
      if (!created.ok) return
      const opened = await openPublicPhotoSet(admin, created.rawToken)
      expect(opened.kind).toBe('active')
      if (opened.kind !== 'active') return
      expect(opened.set.photos).toHaveLength(2)
      expect(opened.set.photos[0]!.location?.lat).toBeCloseTo(44.977753, 5)
    })

    it('a photo-set token never reaches signing or the document view', async () => {
      expect((await lookupShareLink(admin, rawToken)).status).toBe('not_found')
      const doc = await resolveShareLink(admin, rawToken)
      expect(doc.ok).toBe(false)
    })

    it('a shared set is frozen', async () => {
      const { data: set } = await admin
        .from('share_link')
        .select('photo_set_id')
        .eq('id', linkId)
        .single()
      const del = await admin.from('photo_set').delete().eq('id', set!.photo_set_id!)
      expect(del.error?.code).toBe('42501')
      const items = await admin
        .from('photo_set_item')
        .delete()
        .eq('photo_set_id', set!.photo_set_id!)
      expect(items.error?.code).toBe('42501')
    })

    it('revoking the link stops the page and the bytes', async () => {
      const r = await revokeShareLink(admin, {
        companyId: t.A!.companyId,
        linkId,
        revokedBy: t.A!.owner.id,
      })
      expect(r.ok).toBe(true)
      const opened = await openPublicPhotoSet(admin, rawToken)
      expect(opened.kind).toBe('inactive')
      expect(
        await readPublicPhotoBytes(admin, { rawToken, photoId: ids.photo!, size: 'thumb' }),
      ).toBeNull()
    })
  })

  describe('board', () => {
    it('groups photos by session with checklist and sets', async () => {
      const b = await loadPhotoBoard(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.owner.id,
      })
      expect(b.ok).toBe(true)
      if (!b.ok) return
      expect(b.board.sessions).toHaveLength(3)
      expect(b.board.photos).toHaveLength(33)
      expect(b.board.sets.map((s) => s.title).sort()).toEqual(['Week 1', 'With map'])
      const week1 = b.board.sets.find((s) => s.title === 'Week 1')!
      expect(week1.photo_count).toBe(1)
      expect(week1.link?.revoked_at).not.toBeNull()
      // The board says THAT a location exists, never what it is.
      expect(JSON.stringify(b.board)).not.toMatch(/44\.97|93\.26/)
    })
  })

  describe('work gate', () => {
    it('warns before a field capture session on an unsigned change order', async () => {
      const { data: est } = await admin
        .from('estimate')
        .insert({
          company_id: t.A!.companyId,
          project_id: t.A!.projectId,
          version: 1,
          created_by: t.A!.owner.id,
        })
        .select('id')
        .single()
      const { error } = await admin.from('change_order').insert({
        company_id: t.A!.companyId,
        project_id: t.A!.projectId,
        estimate_id: est!.id,
        number: 1,
        title: 'Rotten sheathing',
      })
      expect(error, error?.message).toBeNull()
      const first = await passWorkGate(
        admin,
        fakeReq({}),
        t.A!.crew,
        t.A!.projectId,
        'field_capture',
      )
      expect(first.proceed).toBe(false)
      const acked = await passWorkGate(
        admin,
        fakeReq({ work_gate_acknowledged: true }),
        t.A!.crew,
        t.A!.projectId,
        'field_capture',
      )
      expect(acked.proceed).toBe(true)
      const { data: events } = await admin
        .from('audit_event')
        .select('detail')
        .eq('company_id', t.A!.companyId)
        .eq('action', 'work_gate.acknowledged')
      expect(events).toHaveLength(1)
      expect((events![0]!.detail as { context: string }).context).toBe('field_capture')
    })
  })

  describe('tenancy', () => {
    it("company B's server paths cannot reach company A's photos", async () => {
      const parsed = parseUploadInput(uploadBody(11))
      if (!parsed.ok) throw new Error(parsed.error)
      const up = await uploadPhoto(admin, {
        companyId: t.B!.companyId,
        actorId: t.B!.crew.id,
        sessionId: ids.session!,
        input: parsed.input,
      })
      expect(up.ok).toBe(false)
      if (!up.ok) expect(up.status).toBe(404)
      expect(
        await readPhotoBytes(admin, {
          companyId: t.B!.companyId,
          photoId: ids.photo!,
          size: 'full',
        }),
      ).toBeNull()
      const edit = await updatePhoto(admin, {
        companyId: t.B!.companyId,
        photoId: ids.photo!,
        body: { caption: 'mine now' },
        canManage: true,
      })
      expect(edit.ok).toBe(false)
      const board = await loadPhotoBoard(admin, {
        companyId: t.B!.companyId,
        projectId: t.A!.projectId,
        actorId: t.B!.owner.id,
      })
      expect(board.ok).toBe(false)
    })

    it("Storage RLS: a signed-in member reads their company's photos and not the other's", async () => {
      const { data: rowA } = await admin
        .from('photo')
        .select('storage_path')
        .eq('id', ids.photo!)
        .single()
      const { data: rowB } = await admin
        .from('photo')
        .select('storage_path')
        .eq('id', ids.photoB!)
        .single()
      const userB = createClient<Database>(SUPABASE_URL, ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
      const { error: signErr } = await userB.auth.signInWithPassword({
        email: t.B!.crew.email,
        password: PASSWORD,
      })
      expect(signErr, signErr?.message).toBeNull()
      const own = await userB.storage.from(PROJECT_PHOTOS_BUCKET).download(rowB!.storage_path)
      expect(own.error, own.error?.message).toBeNull()
      expect(own.data?.size).toBeGreaterThan(100)
      const other = await userB.storage.from(PROJECT_PHOTOS_BUCKET).download(rowA!.storage_path)
      expect(other.data).toBeNull()
      expect(other.error).not.toBeNull()
      // And no browser can write into the bucket at all.
      const write = await userB.storage
        .from(PROJECT_PHOTOS_BUCKET)
        .upload(`${t.B!.companyId}/x.jpg`, jpeg(12), { contentType: 'image/jpeg' })
      expect(write.error).not.toBeNull()
      await userB.auth.signOut()
    })
  })
}
