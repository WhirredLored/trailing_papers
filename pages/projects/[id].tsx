import { useState, useEffect, useCallback } from 'react'
import Head from 'next/head'
import { useRouter } from 'next/router'
import Link from 'next/link'
import { getBrowserClient } from '@/lib/supabase-browser'
import { formatCents } from '@/lib/money'
import type { Tables } from '@/types/db'
import { authHeaders, currentAuth } from '@/lib/supabase-browser'
import { DRIFT_WARNING_BP, formatDriftBp, reasonLabel, type ContractPicture } from '@/lib/change-order'
import WorkGateBanner, { type UnsignedChangeOrder } from '@/components/WorkGateBanner'
import InvoicesPanel from '@/components/InvoicesPanel'
import PhaseBoard from '@/components/PhaseBoard'
import PhotoBoard from '@/components/PhotoBoard'
import OfflineSave from '@/components/OfflineSave'

type EstimateSummary = Pick<
  Tables<'estimate'>,
  'id' | 'version' | 'status' | 'total_cents' | 'issued_at'
>

// Mirrors the API's select: '*, property(address_line1, client(name))'
type ProjectDetail = Tables<'project'> & {
  property:
    | (Pick<Tables<'property'>, 'address_line1'> & {
        client: Pick<Tables<'client'>, 'name'> | null
      })
    | null
}

export default function ProjectDetailPage() {
  const router = useRouter()
  const { id } = router.query

  const [project, setProject] = useState<ProjectDetail | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [userId, setUserId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // C15: phases and hours are the field view, so a project opens on them.
  const [activeTab, setActiveTab] = useState<
    'overview' | 'phases' | 'estimate' | 'photos' | 'money'
  >('phases')

  const fetchProject = useCallback(async () => {
    // C17: falls back to the last-known session with no signal, so a project
    // saved for offline opens from the service worker's copy.
    const auth = await currentAuth()
    if (!auth) {
      setLoading(false)
      return
    }
    setCanManage(auth.role === 'owner' || auth.role === 'admin')
    setUserId(auth.userId)

    const res = await fetch(`/api/project/${id}`, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
    }).catch(() => null)

    if (res?.ok) setProject(await res.json())
    setLoading(false)
  }, [id])

  useEffect(() => {
    if (id) fetchProject()
  }, [id, fetchProject])

  // C16: the photo capture screen returns here with ?tab=photos.
  useEffect(() => {
    if (router.query.tab === 'photos') setActiveTab('photos')
  }, [router.query.tab])

  if (loading)
    return (
      <main className="crm-shell">
        <p className="settings-loading">Loading...</p>
      </main>
    )
  if (!project)
    return (
      <main className="crm-shell">
        <p className="settings-loading">Not found.</p>
      </main>
    )

  return (
    <>
      <Head>
        <title>{project.title} — PaperTrail</title>
      </Head>

      <main className="crm-shell">
        <div className="crm-header">
          <Link href={`/properties/${project.property_id}`} className="crm-back-link">
            ← Back to Property
          </Link>
          <h1 className="crm-title">{project.title}</h1>
          <p className="field-hint">
            {project.property?.client?.name} · {project.property?.address_line1} · Status:{' '}
            <strong>{project.status}</strong>
          </p>
          <OfflineSave projectId={project.id} title={project.title} />
        </div>

        {/* C12: the work gate, and the shortest path in the app. */}
        <WorkGateBanner projectId={project.id} context="project_view" />
        <div className="co-quick-row">
          <Link href={`/projects/${project.id}/capture`} className="btn-sign co-quick-btn">
            + Quick change order
          </Link>
          <span className="field-hint">Photo, one line, rough amount — about 30 seconds.</span>
        </div>

        {/* Tab shell as requested in C04 */}
        <div className="tab-bar" role="tablist">
          <button
            role="tab"
            aria-selected={activeTab === 'overview'}
            className={`tab-btn${activeTab === 'overview' ? ' tab-btn--active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            Overview
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'phases'}
            className={`tab-btn${activeTab === 'phases' ? ' tab-btn--active' : ''}`}
            onClick={() => setActiveTab('phases')}
          >
            Phases &amp; hours
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'estimate'}
            className={`tab-btn${activeTab === 'estimate' ? ' tab-btn--active' : ''}`}
            onClick={() => setActiveTab('estimate')}
          >
            Estimate
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'photos'}
            className={`tab-btn${activeTab === 'photos' ? ' tab-btn--active' : ''}`}
            onClick={() => setActiveTab('photos')}
          >
            Photos
          </button>
          <button
            role="tab"
            aria-selected={activeTab === 'money'}
            className={`tab-btn${activeTab === 'money' ? ' tab-btn--active' : ''}`}
            onClick={() => setActiveTab('money')}
          >
            Money
          </button>
        </div>

        <div className="settings-container" style={{ margin: 0 }}>
          {activeTab === 'overview' && (
            <div className="settings-section">
              <h2 className="settings-section-title">Scope & Dates</h2>
              <div
                className="field-row"
                style={{ flexDirection: 'column', gap: '0.5rem', alignItems: 'stretch' }}
              >
                <div>
                  <strong>Scope Summary:</strong> {project.scope_summary || 'None'}
                </div>
                <div>
                  <strong>Start Date:</strong> {project.start_date || 'TBD'}
                </div>
                <div>
                  <strong>Target Date:</strong> {project.target_date || 'TBD'}
                </div>
              </div>
              <p className="field-hint" style={{ marginTop: '2rem' }}>
                More fields will be added in future commits.
              </p>
            </div>
          )}

          {activeTab === 'phases' && (
            <PhaseBoard projectId={project.id} canManage={canManage} currentUserId={userId} />
          )}

          {activeTab === 'estimate' && <EstimatesTab projectId={project.id} />}

          {activeTab === 'photos' && <PhotoBoard projectId={project.id} canManage={canManage} />}

          {activeTab === 'money' && (
            <>
              <MoneyTab projectId={project.id} />
              <div className="settings-section">
                <InvoicesPanel projectId={project.id} canManage={canManage} />
              </div>
            </>
          )}
        </div>
      </main>
    </>
  )
}

/**
 * Every version of the estimate for this project, newest first. Superseded
 * versions stay listed — the evidence chain is the point, so nothing that was
 * ever put in front of a client disappears from the record.
 */
function EstimatesTab({ projectId }: { projectId: string }) {
  const [estimates, setEstimates] = useState<EstimateSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const router = useRouter()

  const fetchEstimates = useCallback(async () => {
    const supabase = getBrowserClient()
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) return

    const res = await fetch(`/api/estimate?project_id=${projectId}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
    })
    if (res.ok) setEstimates((await res.json()) as EstimateSummary[])
    setLoading(false)
  }, [projectId])

  useEffect(() => {
    fetchEstimates()
  }, [fetchEstimates])

  const createEstimate = async () => {
    setCreating(true)
    setError(null)

    const supabase = getBrowserClient()
    const {
      data: { session },
    } = await supabase.auth.getSession()
    if (!session) {
      setError('Your session expired. Sign in again.')
      setCreating(false)
      return
    }

    const res = await fetch('/api/estimate', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ project_id: projectId }),
    })
    const body = await res.json().catch(() => ({ error: 'Could not start an estimate.' }))
    setCreating(false)

    if (res.ok) {
      router.push(`/estimates/${body.id}`)
      return
    }
    // A project holds one open draft at a time; the API points at it.
    if (res.status === 409 && body.estimate_id) {
      router.push(`/estimates/${body.estimate_id}`)
      return
    }
    setError(body.error ?? 'Could not start an estimate.')
  }

  if (loading) return <p className="settings-loading">Loading estimates...</p>

  return (
    <div className="settings-section">
      <div className="crm-section-header">
        <h2 className="settings-section-title">Estimates</h2>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <Link href={`/estimates/new?project_id=${projectId}`} className="btn-primary">
            + Estimate wizard
          </Link>
          <button type="button" className="btn-secondary" onClick={createEstimate} disabled={creating}>
            {creating ? 'Starting...' : 'Blank estimate'}
          </button>
        </div>
      </div>

      {error ? <p className="auth-error">{error}</p> : null}

      {estimates.length === 0 ? (
        <p className="crm-empty">No estimates yet.</p>
      ) : (
        <div className="crm-list">
          {estimates.map((estimate) => (
            <Link key={estimate.id} href={`/estimates/${estimate.id}`} className="crm-list-item">
              <span className="crm-list-title">
                Version {estimate.version} - {formatCents(estimate.total_cents)}
              </span>
              <span className="crm-list-subtitle">
                <span className={`est-status est-status--${estimate.status}`}>
                  {estimate.status}
                </span>
                {estimate.issued_at
                  ? ` - issued ${new Date(estimate.issued_at).toLocaleDateString()}`
                  : ' - not yet issued'}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}

interface ContractResponse {
  baseEstimate: { id: string; version: number; total_cents: number } | null
  changeOrders: Tables<'change_order'>[]
  picture: ContractPicture | null
  unsigned: UnsignedChangeOrder[]
}

/**
 * C12 item 6: contract total = approved estimate + approved change orders.
 * Issued-but-unsigned change orders are shown apart, as money that is NOT yet
 * agreed, never folded into the contract total.
 */
function MoneyTab({ projectId }: { projectId: string }) {
  const router = useRouter()
  const [data, setData] = useState<ContractResponse | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)

  const load = useCallback(async () => {
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch(`/api/change-order?project_id=${projectId}`, { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) setError(body.error ?? 'Could not load the contract.')
    else setData(body as ContractResponse)
  }, [projectId])

  useEffect(() => {
    void load()
  }, [load])

  async function startChangeOrder() {
    setCreating(true)
    setError(null)
    const headers = await authHeaders()
    if (!headers) return
    const res = await fetch('/api/change-order', {
      method: 'POST',
      headers,
      body: JSON.stringify({ project_id: projectId, title: 'New change order' }),
    })
    const body = await res.json().catch(() => ({}))
    setCreating(false)
    if (res.ok) await router.push(`/change-orders/${body.id}`)
    else setError(body.error ?? 'Could not start a change order.')
  }

  if (!data) return <p className="settings-loading">{error ?? 'Loading contract...'}</p>

  const p = data.picture
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">Contract</h2>
      {!p ? (
        <p className="crm-empty">
          No approved estimate yet. The contract starts when the client signs an estimate.
        </p>
      ) : (
        <section className="co-figures" aria-label="Contract summary">
          <div>
            <span>Original contract (estimate v{data.baseEstimate?.version})</span>
            <strong>{formatCents(p.originalCents)}</strong>
          </div>
          <div>
            <span>Approved changes</span>
            <strong>
              {p.approvedChangesCents > 0 ? '+' : ''}
              {formatCents(p.approvedChangesCents)}
            </strong>
          </div>
          <div className="co-fig-new">
            <span>Contract total</span>
            <strong>{formatCents(p.contractCents)}</strong>
          </div>
          <div className={`co-fig-drift${Math.abs(p.approvedDriftBp) >= DRIFT_WARNING_BP ? ' co-fig-drift--warn' : ''}`}>
            <span>Drift from original</span>
            <strong>{formatDriftBp(p.approvedDriftBp)}</strong>
          </div>
          {p.pendingCount > 0 && (
            <div className="co-fig-pending">
              <span>
                Awaiting signature ({p.pendingCount}) — not in the contract
              </span>
              <strong>{formatCents(p.pendingCents)}</strong>
            </div>
          )}
        </section>
      )}

      <div className="crm-section-header" style={{ marginTop: '1.5rem' }}>
        <h2 className="settings-section-title">Change orders</h2>
        {p && (
          <button type="button" className="btn-secondary" onClick={startChangeOrder} disabled={creating}>
            {creating ? 'Starting...' : 'New change order'}
          </button>
        )}
      </div>
      {error ? <p className="auth-error">{error}</p> : null}
      {data.changeOrders.length === 0 ? (
        <p className="crm-empty">No change orders.</p>
      ) : (
        <div className="crm-list">
          {data.changeOrders.map((co) => (
            <Link key={co.id} href={`/change-orders/${co.id}`} className="crm-list-item">
              <span className="crm-list-title">
                CO #{co.number} — {co.title} · {co.total_cents > 0 ? '+' : ''}
                {formatCents(co.total_cents)}
              </span>
              <span className="crm-list-subtitle">
                <span className={`est-status est-status--${co.status}`}>{co.status}</span> · {reasonLabel(co.reason)}
                {co.captured_via === 'fast_capture' ? ' · quick capture' : ''}
              </span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
