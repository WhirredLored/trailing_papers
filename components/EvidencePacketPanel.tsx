import { useCallback, useEffect, useState } from 'react'
import { authHeaders, getBrowserClient } from '@/lib/supabase-browser'

/**
 * C19 — "Export evidence packet" on a job's Details tab. Owner/admin only.
 *
 * Makes one PDF of the whole job record (contract history, signature
 * certificates, payment ledger, hours, photos, client access), stored with its
 * SHA-256 like any issued document. A client copy leaves out internal notes,
 * costs, margins, fees, photo locations and internal-only photos.
 */

interface PacketRow {
  id: string
  scope: 'project' | 'dates' | 'phase'
  from_date: string | null
  to_date: string | null
  include_internal: boolean
  as_of: string
  phase: { name: string } | null
  document: { id: string; number_text: string; sha256: string; byte_size: number } | null
}

interface PhaseOption {
  id: string
  name: string
}

function scopeLabel(p: PacketRow): string {
  if (p.scope === 'dates') return `${p.from_date} to ${p.to_date}`
  if (p.scope === 'phase') return `Phase: ${p.phase?.name ?? '?'}`
  return 'Whole job'
}

export default function EvidencePacketPanel({ projectId }: { projectId: string }) {
  const [phases, setPhases] = useState<PhaseOption[]>([])
  const [packets, setPackets] = useState<PacketRow[]>([])
  const [scope, setScope] = useState<'project' | 'dates' | 'phase'>('project')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [phaseId, setPhaseId] = useState('')
  const [internal, setInternal] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/project/${projectId}/packets`, { headers })
    if (res.ok) setPackets(((await res.json()) as { packets: PacketRow[] }).packets)
  }, [projectId])

  useEffect(() => {
    void load()
    void getBrowserClient()
      .from('phase')
      .select('id, name')
      .eq('project_id', projectId)
      .is('deleted_at', null)
      .order('sort_order')
      .then(({ data }) => setPhases(data ?? []))
  }, [load, projectId])

  async function make() {
    setError(null)
    setNotice(null)
    const headers = await authHeaders()
    if (!headers) return
    setBusy('make')
    try {
      const res = await fetch(`/api/project/${projectId}/packets`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          scope,
          from_date: scope === 'dates' ? fromDate : undefined,
          to_date: scope === 'dates' ? toDate : undefined,
          phase_id: scope === 'phase' ? phaseId : undefined,
          include_internal: internal,
        }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'Could not make the packet.')
        return
      }
      await load()
      const doc = body.document as { id: string; number_text: string }
      await openPdf(doc.id, doc.number_text)
    } finally {
      setBusy(null)
    }
  }

  async function openPdf(documentId: string, name: string) {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/document/${documentId}`, {
      headers: { Authorization: headers.Authorization },
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      setError(body.error ?? 'Could not open the PDF.')
      return
    }
    const url = URL.createObjectURL(await res.blob())
    const a = window.document.createElement('a')
    a.href = url
    a.download = `${name}.pdf`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  async function zip(p: PacketRow) {
    setError(null)
    setNotice(null)
    const headers = await authHeaders()
    if (!headers) return
    setBusy(`zip:${p.id}`)
    try {
      const res = await fetch(`/api/packet/${p.id}/zip`, { method: 'POST', headers })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'Could not build the ZIP.')
        return
      }
      window.location.href = body.url as string
    } finally {
      setBusy(null)
    }
  }

  async function verify(p: PacketRow) {
    setError(null)
    setNotice(null)
    const headers = await authHeaders()
    if (!headers) return
    setBusy(`verify:${p.id}`)
    try {
      const res = await fetch(`/api/packet/${p.id}/verify`, { headers })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'Could not check the packet.')
        return
      }
      const n = p.document?.number_text ?? 'Packet'
      if (!body.storedMatches)
        setError(`${n}: the stored file does NOT match its recorded SHA-256.`)
      else if (!body.regeneratedMatches)
        setNotice(
          `${n}: the stored file is intact. Regenerating it today gives a different file, so a record dated before its cut-off has been edited since.`,
        )
      else
        setNotice(`${n}: the stored file is intact, and regenerating it gives the identical file.`)
    } finally {
      setBusy(null)
    }
  }

  const canMake =
    busy === null &&
    (scope === 'project' ||
      (scope === 'dates' && fromDate && toDate && toDate >= fromDate) ||
      (scope === 'phase' && phaseId))

  return (
    <div className="settings-section">
      <h2 className="settings-section-title">Evidence packet</h2>
      <p className="field-hint">
        One PDF of the job&apos;s record: contract and change orders, signature certificates,
        payments, hours, photos and when the client opened each document. Each packet is stored with
        its fingerprint (SHA-256), so anyone can check it hasn&apos;t been altered.
      </p>

      <div className="inv-form">
        <label className="field-label" htmlFor="pkt-scope">
          Covering
        </label>
        <select
          id="pkt-scope"
          className="field-input"
          value={scope}
          onChange={(e) => setScope(e.target.value as typeof scope)}
        >
          <option value="project">The whole job</option>
          <option value="dates">A date range</option>
          <option value="phase" disabled={phases.length === 0}>
            One phase
          </option>
        </select>
        {scope === 'dates' && (
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              aria-label="From"
              type="date"
              className="field-input"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
            />
            <input
              aria-label="To"
              type="date"
              className="field-input"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
            />
          </div>
        )}
        {scope === 'phase' && (
          <select
            aria-label="Phase"
            className="field-input"
            value={phaseId}
            onChange={(e) => setPhaseId(e.target.value)}
          >
            <option value="">Pick a phase</option>
            {phases.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        {scope !== 'project' && (
          <p className="field-hint">
            Hours and photos follow this choice. The contract, signatures and payments are always
            complete.
          </p>
        )}
        <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={internal}
            onChange={(e) => setInternal(e.target.checked)}
          />
          Include internal notes, costs and margins (for your records, not the client)
        </label>
        <button
          type="button"
          className="btn-primary"
          disabled={!canMake}
          onClick={() => void make()}
        >
          {busy === 'make'
            ? 'Making packet...'
            : internal
              ? 'Make internal packet'
              : 'Make client packet'}
        </button>
      </div>

      {error && <p className="auth-error">{error}</p>}
      {notice && <p className="field-hint">{notice}</p>}

      {packets.length > 0 && (
        <ul className="crm-list" style={{ marginTop: '1rem' }}>
          {packets.map((p) => (
            <li key={p.id} className="crm-list-item" style={{ display: 'block' }}>
              <div className="crm-list-title">
                {p.document?.number_text} - {p.include_internal ? 'Internal' : 'Client copy'}
              </div>
              <div className="crm-list-subtitle">
                {scopeLabel(p)} - as of {p.as_of.slice(0, 16).replace('T', ' ')} UTC
              </div>
              <div
                style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.5rem' }}
              >
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null || !p.document}
                  onClick={() => p.document && void openPdf(p.document.id, p.document.number_text)}
                >
                  PDF
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => void zip(p)}
                >
                  {busy === `zip:${p.id}` ? 'Building...' : 'PDF + photos (ZIP)'}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={busy !== null}
                  onClick={() => void verify(p)}
                >
                  {busy === `verify:${p.id}` ? 'Checking...' : 'Check'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
