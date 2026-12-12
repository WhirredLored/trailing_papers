/**
 * C17 acceptance against the live project — the server half of offline sync.
 *
 * HOW TO RUN
 *   npm run test:offline
 *
 * Every write the phone queues must land exactly once however often it is
 * replayed, and a change to a mutable field resolves last-write-wins with the
 * losing value kept in the audit log. This drives each server path the sync
 * engine calls, twice where a replay is possible:
 *   - a photo session created with the phone's id and start time, then a photo;
 *   - a timer kept on the phone, synced as a finished entry;
 *   - a server timer stopped offline, synced as a stop at that moment;
 *   - phase status / notes and session notes / weather as field writes;
 *   - a quick change order with the phone's capture id;
 *   - the work gate on work captured with no signal (recorded, never refused).
 *
 * Seeds BOTH tenants (CLAUDE.md). Tenant B proves none of these paths reaches
 * company A's rows, even holding A's ids.
 *
 * Teardown is in foreign-key order and THROWS on anything left behind:
 *   storage → photos (purge_project_photos) → change orders → sync receipts →
 *   audit → phases/time (purge_project_phases) → checklists → estimates →
 *   project/property/client → users → company
 */

import { createHash, randomUUID } from 'node:crypto'
import type { NextApiRequest } from 'next'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Database } from '@/types/supabase'
import type { AuthUser } from './auth-server'
import { CHANGE_ORDER_PHOTOS_BUCKET, fastCaptureChangeOrder } from './change-order-server'
import { createManualEntry, loadPhase, passWorkGate, startTimer, stopTimerAt } from './phase-server'
import {
  PROJECT_PHOTOS_BUCKET,
  parseSessionInput,
  parseUploadInput,
  startPhotoSession,
  uploadPhoto,
} from './photo-server'
import { applyFieldWrite, parseFieldWrite, type FieldWrite } from './sync-server'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.warn('[offline-db.test] Skipping — Supabase env vars not set.')
} else {
  const admin: SupabaseClient<Database> = createClient<Database>(SUPABASE_URL, SERVICE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  vi.setConfig({ testTimeout: 90_000 })

  const TAG = `c17-${Date.now()}`
  const PASSWORD = `pw-${randomUUID()}`

  interface Tenant {
    companyId: string
    projectId: string
    bareProjectId: string
    phases: Record<string, string>
    owner: AuthUser
    crew: AuthUser
  }
  const t: Partial<Record<'A' | 'B', Tenant>> = {}
  const userIds: string[] = []

  const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

  function seg(marker: number, payload: number[]): number[] {
    const len = payload.length + 2
    return [0xff, marker, (len >> 8) & 0xff, len & 0xff, ...payload]
  }
  function jpeg(seed: number): Uint8Array {
    return new Uint8Array([
      0xff,
      0xd8,
      ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
      ...seg(0xc0, [8, 0x01, 0xe0, 0x02, 0x80, 1, 1, 0x11, 0]),
      ...seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
      ...Array.from({ length: 120 }, (_, i) => (i * 7 + seed) & 0x7f),
      0xff,
      0xd9,
    ])
  }
  const dataUrl = (b: Uint8Array) => `data:image/jpeg;base64,${Buffer.from(b).toString('base64')}`

  async function makeUser(companyId: string, role: 'owner' | 'crew', label: string) {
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
    return { id, companyId, role, email } as AuthUser
  }

  async function seed(label: 'A' | 'B'): Promise<Tenant> {
    const { data: company } = await admin
      .from('company')
      .insert({ name: `${TAG}-${label}`, legal_name: `${TAG} ${label} LLC` })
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
      .insert({ company_id: companyId, client_id: client!.id, address_line1: '17 Offline Rd' })
      .select()
      .single()
    const { data: project } = await admin
      .from('project')
      .insert({
        company_id: companyId,
        property_id: property!.id,
        title: `${TAG} ${label} job`,
        status: 'approved',
      })
      .select()
      .single()
    const { data: bare } = await admin
      .from('project')
      .insert({ company_id: companyId, property_id: property!.id, title: `${TAG} ${label} bare` })
      .select()
      .single()
    const { error: estErr } = await admin.from('estimate').insert({
      company_id: companyId,
      project_id: project!.id,
      version: 1,
      status: 'approved',
      issued_at: new Date().toISOString(),
      subtotal_cents: 1_000_000,
      total_cents: 1_000_000,
    })
    expect(estErr, estErr?.message).toBeNull()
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
    return {
      companyId,
      projectId: project!.id,
      bareProjectId: bare!.id,
      phases,
      owner,
      crew,
    }
  }

  const fakeReq = (body: Record<string, unknown>) =>
    ({
      body,
      headers: { 'user-agent': 'vitest C17', 'x-forwarded-for': '203.0.113.17' },
      socket: {},
    }) as unknown as NextApiRequest

  function write(over: Partial<FieldWrite> & Pick<FieldWrite, 'entityId'>): FieldWrite {
    const parsed = parseFieldWrite({
      client_id: over.clientId ?? randomUUID(),
      entity: over.entity ?? 'phase',
      entity_id: over.entityId,
      field: over.field ?? 'status',
      value: over.value === undefined ? 'in_progress' : over.value,
      changed_at: over.changedAt ?? new Date().toISOString(),
    })
    if (typeof parsed === 'string') throw new Error(parsed)
    return parsed
  }

  async function audit(companyId: string, action: string) {
    const { data, error } = await admin
      .from('audit_event')
      .select('entity_id, detail, actor_user_id')
      .eq('company_id', companyId)
      .eq('action', action)
      .order('occurred_at', { ascending: true })
    if (error) throw new Error(error.message)
    return data ?? []
  }

  /** When the row's status last changed, as the server recorded it. */
  async function statusChangedAt(phaseId: string): Promise<number> {
    const { data, error } = await admin
      .from('phase')
      .select('status_changed_at')
      .eq('id', phaseId)
      .single()
    if (error) throw new Error(error.message)
    return new Date(data.status_changed_at ?? 0).getTime()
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
    for (const s of seeded) {
      const { data: rows } = await admin
        .from('photo')
        .select('storage_path, thumbnail_path')
        .eq('company_id', s.companyId)
      const paths = (rows ?? []).flatMap((r) => [r.storage_path, r.thumbnail_path])
      if (paths.length)
        fail('storage photos', await admin.storage.from(PROJECT_PHOTOS_BUCKET).remove(paths))
      const { data: cos } = await admin
        .from('change_order')
        .select('id, capture_photo_path')
        .eq('company_id', s.companyId)
      const coPaths = (cos ?? []).map((c) => c.capture_photo_path).filter(Boolean) as string[]
      if (coPaths.length)
        fail(
          'storage co photos',
          await admin.storage.from(CHANGE_ORDER_PHOTOS_BUCKET).remove(coPaths),
        )
      const { data: projects } = await admin
        .from('project')
        .select('id')
        .eq('company_id', s.companyId)
      for (const p of projects ?? [])
        fail(
          'purge_project_photos',
          await admin.rpc('purge_project_photos', { p_project_id: p.id }),
        )
      for (const c of cos ?? [])
        fail('purge_change_order', await admin.rpc('purge_change_order', { p_id: c.id }))
      fail(
        'purge_sync_receipts',
        await admin.rpc('purge_sync_receipts', { p_company_id: s.companyId }),
      )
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
      for (const table of ['project', 'property', 'client', 'app_user'] as const)
        fail(table, await admin.from(table).delete().eq('company_id', s.companyId))
    }
    for (const id of userIds) {
      const { error } = await admin.auth.admin.deleteUser(id)
      if (error) failures.push(`deleteUser: ${error.message}`)
    }
    for (const s of seeded)
      fail('company', await admin.from('company').delete().eq('id', s.companyId))
    for (const s of seeded) {
      for (const table of [
        'sync_receipt',
        'photo',
        'photo_session',
        'time_entry',
        'change_order',
      ] as const) {
        const { count } = await admin
          .from(table)
          .select('*', { count: 'exact', head: true })
          .eq('company_id', s.companyId)
        if (count) failures.push(`${table} rows left for ${s.companyId}`)
      }
      const { count } = await admin
        .from('company')
        .select('id', { count: 'exact', head: true })
        .eq('id', s.companyId)
      if (count) failures.push(`company ${s.companyId} still exists`)
    }
    if (failures.length)
      throw new Error(`[offline-db.test] teardown left fixtures:\n  ${failures.join('\n  ')}`)
  })

  // ---------------------------------------------------------------------------

  describe('photo session started with no signal', () => {
    const sessionId = randomUUID()

    it('keeps the phone’s id and start time, and a replay lands once', async () => {
      const startedAt = minutesAgo(45)
      const parsed = parseSessionInput({
        id: sessionId,
        phase_id: t.A!.phases['Water barrier'],
        kind: 'progress',
        started_at: startedAt,
        captured_offline: true,
      })
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) return
      const params = {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.crew.id,
        input: parsed.input,
      }
      const first = await startPhotoSession(admin, params)
      const again = await startPhotoSession(admin, params)
      expect(first.ok && again.ok).toBe(true)
      if (!first.ok || !again.ok) return
      expect(first.duplicate).toBe(false)
      expect(again.duplicate).toBe(true)
      expect(first.session.id).toBe(sessionId)
      expect(new Date(first.session.started_at).toISOString()).toBe(startedAt)
      const { data: rows } = await admin
        .from('photo_session')
        .select('id, captured_offline')
        .eq('id', sessionId)
      expect(rows).toEqual([{ id: sessionId, captured_offline: true }])
    })

    it('refuses a start time from the far past or future', () => {
      const old = parseSessionInput({
        phase_id: t.A!.phases.Demo,
        kind: 'progress',
        started_at: new Date(Date.now() - 40 * 86_400_000).toISOString(),
      })
      expect(old.ok).toBe(false)
      const ahead = parseSessionInput({
        phase_id: t.A!.phases.Demo,
        kind: 'progress',
        started_at: new Date(Date.now() + 3_600_000).toISOString(),
      })
      // A phone clock running ahead is clamped to now, not trusted.
      expect(ahead.ok && new Date(ahead.input.startedAt!).getTime()).toBeLessThanOrEqual(
        Date.now() + 1000,
      )
    })

    it('takes its queued photo once, however often the upload is replayed', async () => {
      const photo = jpeg(3)
      const body = {
        client_upload_id: randomUUID(),
        photo: dataUrl(photo),
        thumbnail: dataUrl(jpeg(4)),
        sha256: createHash('sha256').update(photo).digest('hex'),
        captured_at: minutesAgo(40),
        lat: null,
        lon: null,
        accuracy_m: null,
        checklist_label: 'Overlap at seams',
      }
      for (let i = 0; i < 3; i++) {
        const parsed = parseUploadInput(body)
        if (!parsed.ok) throw new Error(parsed.error)
        const out = await uploadPhoto(admin, {
          companyId: t.A!.companyId,
          actorId: t.A!.crew.id,
          sessionId,
          input: parsed.input,
        })
        expect(out.ok, out.ok ? '' : out.error).toBe(true)
      }
      const { count } = await admin
        .from('photo')
        .select('id', { count: 'exact', head: true })
        .eq('session_id', sessionId)
      expect(count).toBe(1)
    })

    it('company B cannot claim the id', async () => {
      const parsed = parseSessionInput({
        id: sessionId,
        phase_id: t.B!.phases.Demo,
        kind: 'progress',
      })
      if (!parsed.ok) throw new Error(parsed.error)
      const out = await startPhotoSession(admin, {
        companyId: t.B!.companyId,
        projectId: t.B!.projectId,
        actorId: t.B!.crew.id,
        input: parsed.input,
      })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.status).toBe(409)
    })
  })

  describe('time kept on the phone', () => {
    const entryId = randomUUID()

    it('a timer run offline syncs as one finished entry, marked as such', async () => {
      const phase = await loadPhase(admin, { companyId: t.A!.companyId, id: t.A!.phases.Demo! })
      const params = {
        companyId: t.A!.companyId,
        userId: t.A!.crew.id,
        phase: phase!,
        startedAt: minutesAgo(180),
        endedAt: minutesAgo(120),
        note: null,
        id: entryId,
        source: 'timer' as const,
        createdOffline: true,
      }
      const first = await createManualEntry(admin, params)
      const again = await createManualEntry(admin, params)
      expect(first.ok && again.ok).toBe(true)
      if (!first.ok || !again.ok) return
      expect([first.duplicate, again.duplicate]).toEqual([false, true])
      const { data } = await admin
        .from('time_entry')
        .select('id, source, created_offline')
        .eq('company_id', t.A!.companyId)
        .eq('id', entryId)
      expect(data).toEqual([{ id: entryId, source: 'timer', created_offline: true }])
    })

    it('another user — or company — reusing the id is refused', async () => {
      const phaseA = await loadPhase(admin, { companyId: t.A!.companyId, id: t.A!.phases.Demo! })
      const sameCompany = await createManualEntry(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phase: phaseA!,
        startedAt: minutesAgo(300),
        endedAt: minutesAgo(290),
        note: null,
        id: entryId,
      })
      expect(sameCompany.ok).toBe(false)
      const phaseB = await loadPhase(admin, { companyId: t.B!.companyId, id: t.B!.phases.Demo! })
      const otherCompany = await createManualEntry(admin, {
        companyId: t.B!.companyId,
        userId: t.B!.crew.id,
        phase: phaseB!,
        startedAt: minutesAgo(300),
        endedAt: minutesAgo(290),
        note: null,
        id: entryId,
      })
      expect(otherCompany.ok).toBe(false)
      if (!otherCompany.ok) expect(otherCompany.status).toBe(409)
    })

    it('a server timer stopped offline ends when the phone said, once', async () => {
      const started = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phaseId: t.A!.phases.Siding!,
        note: null,
      })
      expect(started.ok, started.ok ? '' : started.error).toBe(true)
      if (!started.ok) return
      // Let the clock run, then stop it "two seconds ago" on the phone.
      await new Promise((r) => setTimeout(r, 4000))
      const stopAt = new Date(Date.now() - 2000).toISOString()
      const params = {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        entryId: started.started.id,
        endedAt: stopAt,
      }
      const first = await stopTimerAt(admin, params)
      const again = await stopTimerAt(admin, { ...params, endedAt: new Date().toISOString() })
      expect(first.ok && again.ok).toBe(true)
      if (!first.ok || !again.ok) return
      expect(new Date(first.stopped!.ended_at!).toISOString()).toBe(stopAt)
      expect(again.alreadyStopped).toBe(true)
      const { data } = await admin
        .from('time_entry')
        .select('ended_at')
        .eq('id', started.started.id)
        .single()
      expect(new Date(data!.ended_at!).toISOString()).toBe(stopAt)
    })

    it('a phone clock ahead cannot end an entry in the future', async () => {
      const started = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        phaseId: t.A!.phases.Siding!,
        note: null,
      })
      if (!started.ok) throw new Error(started.error)
      const out = await stopTimerAt(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.owner.id,
        entryId: started.started.id,
        endedAt: new Date(Date.now() + 3_600_000).toISOString(),
      })
      expect(out.ok).toBe(true)
      if (!out.ok) return
      expect(new Date(out.stopped!.ended_at!).getTime()).toBeLessThanOrEqual(Date.now() + 1000)
    })

    it("company B cannot stop company A's timer", async () => {
      const started = await startTimer(admin, {
        companyId: t.A!.companyId,
        userId: t.A!.crew.id,
        phaseId: t.A!.phases.Siding!,
        note: null,
      })
      if (!started.ok) throw new Error(started.error)
      const out = await stopTimerAt(admin, {
        companyId: t.B!.companyId,
        userId: t.B!.crew.id,
        entryId: started.started.id,
        endedAt: new Date().toISOString(),
      })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.status).toBe(404)
      const { data } = await admin
        .from('time_entry')
        .select('ended_at')
        .eq('id', started.started.id)
        .single()
      expect(data!.ended_at).toBeNull()
    })
  })

  describe('mutable fields: last write wins, the loser is kept', () => {
    it('an older offline change loses to a newer one, and says so', async () => {
      const phase = t.A!.phases['Water barrier']!
      // Two phones, both offline after the phase was loaded: the one tapped
      // later wins, whichever syncs first.
      const base = await statusChangedAt(phase)
      const newer = write({
        entityId: phase,
        value: 'complete',
        changedAt: new Date(base + 2000).toISOString(),
      })
      const older = write({
        entityId: phase,
        value: 'in_progress',
        changedAt: new Date(base + 1000).toISOString(),
      })
      const a = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.crew.id,
        write: newer,
      })
      const b = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        write: older,
      })
      expect(a.ok && a.result.outcome).toBe('applied')
      expect(b.ok && b.result.outcome).toBe('superseded')
      const { data } = await admin.from('phase').select('status').eq('id', phase).single()
      expect(data!.status).toBe('complete')
      const lost = await audit(t.A!.companyId, 'offline_write.superseded')
      expect(lost).toHaveLength(1)
      expect(lost[0]!.detail).toMatchObject({
        field: 'status',
        lost_value: 'in_progress',
        kept_value: 'complete',
      })
      expect(lost[0]!.actor_user_id).toBe(t.A!.owner.id)
    })

    it('a newer change replaces, keeping the replaced value in the audit log', async () => {
      const phase = t.A!.phases['Water barrier']!
      const w = write({ entityId: phase, value: 'blocked' })
      const out = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.crew.id,
        write: w,
      })
      expect(out.ok && out.result.outcome).toBe('applied')
      const applied = await audit(t.A!.companyId, 'offline_write.applied')
      expect(applied.at(-1)!.detail).toMatchObject({
        value: 'blocked',
        replaced_value: 'complete',
      })
    })

    it('a change made with signal after an offline one is not overwritten by its late sync', async () => {
      const phase = t.A!.phases.Siding!
      // Typed offline, then the office edits with signal, then the phone syncs.
      const offlineAt = new Date().toISOString()
      await new Promise((r) => setTimeout(r, 1500))
      const { error } = await admin.from('phase').update({ notes: 'Office note' }).eq('id', phase)
      expect(error, error?.message).toBeNull()
      const out = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.crew.id,
        write: write({
          entityId: phase,
          field: 'notes',
          value: 'Field note',
          changedAt: offlineAt,
        }),
      })
      expect(out.ok && out.result.outcome).toBe('superseded')
      const { data } = await admin.from('phase').select('notes').eq('id', phase).single()
      expect(data!.notes).toBe('Office note')
    })

    it('a replay returns the first outcome and writes nothing more', async () => {
      const phase = t.A!.phases.Demo!
      const w = write({ entityId: phase, value: 'in_progress' })
      const params = { companyId: t.A!.companyId, actorId: t.A!.crew.id, write: w }
      const first = await applyFieldWrite(admin, params)
      const before = (await audit(t.A!.companyId, 'offline_write.applied')).length
      const again = await applyFieldWrite(admin, params)
      expect(first.ok && first.result.duplicate).toBe(false)
      expect(again.ok && again.result).toMatchObject({ outcome: 'applied', duplicate: true })
      expect((await audit(t.A!.companyId, 'offline_write.applied')).length).toBe(before)
      const { count } = await admin
        .from('sync_receipt')
        .select('*', { count: 'exact', head: true })
        .eq('company_id', t.A!.companyId)
        .eq('client_id', w.clientId)
      expect(count).toBe(1)
    })

    it('a phone clock ahead cannot win every future conflict', async () => {
      const phase = t.A!.phases.Demo!
      const ahead = write({
        entityId: phase,
        field: 'notes',
        value: 'From the future',
        changedAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.crew.id,
        write: ahead,
      })
      await new Promise((r) => setTimeout(r, 1500))
      const later = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.owner.id,
        write: write({ entityId: phase, field: 'notes', value: 'Actually later' }),
      })
      expect(later.ok && later.result.outcome).toBe('applied')
    })

    it('session notes and weather resolve the same way', async () => {
      const parsed = parseSessionInput({ phase_id: t.A!.phases.Demo, kind: 'before' })
      if (!parsed.ok) throw new Error(parsed.error)
      const s = await startPhotoSession(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.crew.id,
        input: parsed.input,
      })
      if (!s.ok) throw new Error(s.error)
      const out = await applyFieldWrite(admin, {
        companyId: t.A!.companyId,
        actorId: t.A!.crew.id,
        write: write({
          entity: 'photo_session',
          entityId: s.session.id,
          field: 'weather_note',
          value: '38°F, sleet',
        }),
      })
      expect(out.ok && out.result.outcome).toBe('applied')
      const { data } = await admin
        .from('photo_session')
        .select('weather_note')
        .eq('id', s.session.id)
        .single()
      expect(data!.weather_note).toBe('38°F, sleet')
    })

    it('refuses fields that are not field-capture data', () => {
      expect(
        parseFieldWrite({
          client_id: randomUUID(),
          entity: 'phase',
          entity_id: t.A!.phases.Demo,
          field: 'estimated_hours',
          value: '99',
          changed_at: new Date().toISOString(),
        }),
      ).toMatch(/cannot be changed offline/)
      expect(parseFieldWrite({ entity: 'phase' })).toMatch(/client_id/)
    })

    it("company B cannot write company A's phase, even with its id", async () => {
      const phase = t.A!.phases.Demo!
      const out = await applyFieldWrite(admin, {
        companyId: t.B!.companyId,
        actorId: t.B!.crew.id,
        write: write({ entityId: phase, value: 'cancelled' }),
      })
      expect(out.ok).toBe(false)
      if (!out.ok) expect(out.status).toBe(404)
      const { data } = await admin.from('phase').select('status').eq('id', phase).single()
      expect(data!.status).not.toBe('cancelled')
    })
  })

  describe('quick change order captured offline', () => {
    const captureId = randomUUID()
    const photo = dataUrl(jpeg(9))

    it('becomes exactly one draft, with one stored photo, however often it is sent', async () => {
      const params = {
        companyId: t.A!.companyId,
        projectId: t.A!.projectId,
        actorId: t.A!.crew.id,
        description: 'Rotted sheathing behind the kitchen window',
        amountCents: 45_000,
        photoDataUrl: photo,
        clientCaptureId: captureId,
        capturedOffline: true,
      }
      const first = await fastCaptureChangeOrder(admin, params)
      const again = await fastCaptureChangeOrder(admin, params)
      const third = await fastCaptureChangeOrder(admin, params)
      expect(first.ok && again.ok && third.ok).toBe(true)
      if (!first.ok || !again.ok || !third.ok) return
      expect(again.changeOrder.id).toBe(first.changeOrder.id)
      expect(third.duplicate).toBe(true)
      const { data: cos } = await admin
        .from('change_order')
        .select('id, captured_offline, client_capture_id, captured_via, status')
        .eq('company_id', t.A!.companyId)
      expect(cos).toEqual([
        {
          id: first.changeOrder.id,
          captured_offline: true,
          client_capture_id: captureId,
          captured_via: 'fast_capture',
          status: 'draft',
        },
      ])
      const { count: lines } = await admin
        .from('change_order_line')
        .select('id', { count: 'exact', head: true })
        .eq('change_order_id', first.changeOrder.id)
      expect(lines).toBe(1)
      const { data: objs } = await admin.storage
        .from(CHANGE_ORDER_PHOTOS_BUCKET)
        .list(`${t.A!.companyId}/${t.A!.projectId}`)
      expect(objs!.length).toBe(1)
    })

    it('still refuses a project with no approved estimate', async () => {
      const out = await fastCaptureChangeOrder(admin, {
        companyId: t.A!.companyId,
        projectId: t.A!.bareProjectId,
        actorId: t.A!.crew.id,
        description: 'Extra trim',
        amountCents: 1_000,
        clientCaptureId: randomUUID(),
        capturedOffline: true,
      })
      expect(out.ok).toBe(false)
    })

    it('company B cannot reuse the capture id to reach A', async () => {
      const out = await fastCaptureChangeOrder(admin, {
        companyId: t.B!.companyId,
        projectId: t.B!.projectId,
        actorId: t.B!.crew.id,
        description: 'Not yours',
        amountCents: 1_000,
        clientCaptureId: captureId,
        capturedOffline: true,
      })
      // B's own capture id space: it gets its own draft, never A's.
      if (out.ok) expect(out.changeOrder.company_id).toBe(t.B!.companyId)
      const { count } = await admin
        .from('change_order')
        .select('id', { count: 'exact', head: true })
        .eq('company_id', t.A!.companyId)
      expect(count).toBe(1)
    })
  })

  describe('the work gate offline', () => {
    it('work captured with no signal proceeds and is recorded as such', async () => {
      // Tenant A now has an unsigned draft change order (above).
      const gate = await passWorkGate(
        admin,
        fakeReq({ work_gate_offline: true }),
        t.A!.crew,
        t.A!.projectId,
        'phase_log',
      )
      expect(gate.proceed).toBe(true)
      const rows = await audit(t.A!.companyId, 'work_gate.offline_capture')
      expect(rows.length).toBeGreaterThanOrEqual(1)
      expect(rows.at(-1)!.detail).toMatchObject({ context: 'phase_log' })
      // With signal, the warning is still required first.
      const online = await passWorkGate(admin, fakeReq({}), t.A!.crew, t.A!.projectId, 'phase_log')
      expect(online.proceed).toBe(false)
    })
  })
}
