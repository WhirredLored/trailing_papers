import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { authHeaders } from '@/lib/supabase-browser'
import { formatCents } from '@/lib/money'

/**
 * The work gate (C12 item 4): "NOT APPROVED — do not proceed".
 *
 * Shown wherever work gets done against a project that has a change order in
 * draft or issued-but-unsigned state. It WARNS and never blocks — a contractor
 * may genuinely have to proceed on a verbal, and a tool that blocks real work
 * gets abandoned. What it does instead is make proceeding a recorded choice:
 * "I understand — proceeding anyway" writes who, when, from where, and exactly
 * which change orders were on screen into the audit log.
 */

export interface UnsignedChangeOrder {
  id: string
  number: number
  title: string
  status: string
  total_cents: number
}

interface Props {
  projectId: string
  context: 'project_view' | 'field_capture'
  /** Already fetched by the parent; the banner fetches its own when omitted. */
  unsigned?: UnsignedChangeOrder[]
}

export default function WorkGateBanner({ projectId, context, unsigned: provided }: Props) {
  const [unsigned, setUnsigned] = useState<UnsignedChangeOrder[]>(provided ?? [])
  const [ackAt, setAckAt] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (provided) return
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/change-order?project_id=${projectId}`, { headers })
    if (res.ok) setUnsigned(((await res.json()) as { unsigned: UnsignedChangeOrder[] }).unsigned)
  }, [projectId, provided])

  useEffect(() => {
    if (provided) setUnsigned(provided)
    else void load()
  }, [provided, load])

  if (unsigned.length === 0) return null

  async function acknowledge() {
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch(`/api/project/${projectId}/work-gate`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ context }),
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error ?? 'Could not record the acknowledgement.')
      setAckAt(new Date().toLocaleString())
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not record the acknowledgement.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workgate" role="alert">
      <div className="workgate-title">NOT APPROVED — do not proceed</div>
      <p className="workgate-text">
        {unsigned.length === 1
          ? 'This change order is'
          : `These ${unsigned.length} change orders are`}{' '}
        not signed by the client. Work done on {unsigned.length === 1 ? 'it' : 'them'} now may not
        be paid for.
      </p>
      <ul className="workgate-list">
        {unsigned.map((co) => (
          <li key={co.id}>
            <Link href={`/change-orders/${co.id}`}>
              CO #{co.number} — {co.title}
            </Link>{' '}
            <span className="workgate-meta">
              {co.status === 'draft' ? 'draft, not sent' : 'sent, awaiting signature'} ·{' '}
              {formatCents(co.total_cents)}
            </span>
          </li>
        ))}
      </ul>
      {ackAt ? (
        <p className="workgate-ack">Acknowledged {ackAt}. Recorded in the project’s audit trail.</p>
      ) : (
        <button type="button" className="workgate-btn" onClick={acknowledge} disabled={busy}>
          {busy ? 'Recording…' : 'I understand — proceeding anyway'}
        </button>
      )}
      {error && <p className="workgate-error">{error}</p>}
    </div>
  )
}
