import { useCallback, useEffect, useState, type DragEvent } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'
import { PIPELINE, STATUS_LABEL, type PipelineCard, type ProjectStatus } from '@/lib/pipeline'

/**
 * The project pipeline. A card only offers the moves the database will accept
 * right now: tap a "→ Status" button (phones) or drag it to a column (desktop);
 * columns that would refuse the card are never drop targets.
 */
const COLUMNS: ProjectStatus[] = [...PIPELINE, 'lost']

export default function PipelinePage() {
  const router = useRouter()
  const [cards, setCards] = useState<PipelineCard[] | null>(null)
  const [canMove, setCanMove] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [dragging, setDragging] = useState<PipelineCard | null>(null)
  const [showLost, setShowLost] = useState(false)

  const load = useCallback(async () => {
    const h = await authHeaders()
    if (!h) {
      void router.replace('/auth/login?next=/pipeline')
      return
    }
    const r = await fetch('/api/pipeline', { headers: h })
    const b = await r.json().catch(() => ({}))
    if (!r.ok) {
      setError(b.error ?? 'Could not load the pipeline. Check your signal.')
      return
    }
    setCards(b.cards)
    setCanMove(b.canMove)
  }, [router])

  useEffect(() => {
    void load()
  }, [load])

  async function move(card: PipelineCard, to: ProjectStatus) {
    if (!card.targets.includes(to)) return
    setBusy(card.id)
    setError(null)
    const h = await authHeaders()
    const r = h
      ? await fetch(`/api/project/${card.id}/transition`, {
          method: 'POST',
          headers: h,
          body: JSON.stringify({ to }),
        })
      : null
    const b = r ? await r.json().catch(() => ({})) : {}
    if (!r?.ok) setError(b.error ?? 'Could not move it.')
    await load()
    setBusy(null)
  }

  function onDrop(e: DragEvent, to: ProjectStatus) {
    e.preventDefault()
    const c = dragging
    setDragging(null)
    if (c && c.targets.includes(to)) void move(c, to)
  }

  const columns = COLUMNS.filter((c) => c !== 'lost' || showLost)

  return (
    <>
      <Head>
        <title>Pipeline — PaperTrail</title>
      </Head>
      <main className="crm-shell pl-shell">
        <div className="crm-header">
          <h1 className="crm-title">Pipeline</h1>
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
            <Link href="/jobs/new" className="btn-primary">
              + New job
            </Link>
            <Link href="/schedule" className="btn-secondary">
              Schedule
            </Link>
            <Link href="/clients" className="btn-secondary">
              Clients
            </Link>
            <button type="button" className="btn-secondary" onClick={() => setShowLost((v) => !v)}>
              {showLost ? 'Hide lost' : 'Show lost'}
            </button>
          </div>
        </div>
        {error ? (
          <p className="wiz-error" role="alert">
            {error}
          </p>
        ) : null}
        {!cards ? (
          <p className="crm-empty">Loading…</p>
        ) : (
          <div className="pl-board">
            {columns.map((col) => {
              const here = cards.filter((c) => c.status === col)
              const accepts = dragging ? dragging.targets.includes(col) : false
              return (
                <section
                  key={col}
                  className={`pl-col${accepts ? ' pl-col--accepts' : ''}${dragging && !accepts && dragging.status !== col ? ' pl-col--refuses' : ''}`}
                  aria-label={STATUS_LABEL[col]}
                  data-status={col}
                  onDragOver={(e) => {
                    if (accepts) e.preventDefault()
                  }}
                  onDrop={(e) => onDrop(e, col)}
                >
                  <h2 className="pl-col-title">
                    {STATUS_LABEL[col]} <span className="pl-count">{here.length}</span>
                  </h2>
                  {here.map((c) => (
                    <article
                      key={c.id}
                      className="pl-card"
                      draggable={canMove && c.targets.length > 0}
                      onDragStart={() => setDragging(c)}
                      onDragEnd={() => setDragging(null)}
                      data-project={c.id}
                    >
                      <Link href={`/projects/${c.id}`} className="pl-card-title">
                        {c.title}
                      </Link>
                      <p className="pl-card-meta">
                        {[c.clientName, c.address].filter(Boolean).join(' · ') || '—'}
                      </p>
                      {canMove && c.targets.length > 0 ? (
                        <div className="pl-moves">
                          {c.targets.map((t) => (
                            <button
                              key={t}
                              type="button"
                              className="pl-move"
                              disabled={busy === c.id}
                              onClick={() => void move(c, t)}
                            >
                              → {STATUS_LABEL[t]}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </article>
                  ))}
                </section>
              )
            })}
          </div>
        )}
      </main>
    </>
  )
}
