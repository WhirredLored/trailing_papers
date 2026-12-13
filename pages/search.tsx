import { useEffect, useRef, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import { authHeaders } from '@/lib/supabase-browser'

/** Search clients, addresses, jobs and document numbers (EST-0012, INV-0003…). */

type Hit = { kind: string; id: string; label: string; detail: string | null; href: string }

const KIND_LABEL: Record<string, string> = {
  client: 'Client',
  property: 'Address',
  project: 'Job',
  document: 'Document',
}

export default function SearchPage() {
  const router = useRouter()
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (typeof router.query.q === 'string') setQ(router.query.q)
  }, [router.query.q])

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) {
      setHits(null)
      return
    }
    const mine = ++seq.current
    const t = setTimeout(async () => {
      const h = await authHeaders()
      if (!h) {
        void router.replace('/auth/login?next=/search')
        return
      }
      const r = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { headers: h })
      const b = await r.json().catch(() => ({}))
      if (mine !== seq.current) return // a newer search is in flight
      if (!r.ok) {
        setError(b.error ?? 'Search failed. Check your signal.')
        return
      }
      setError(null)
      setHits(b.hits)
    }, 250)
    return () => clearTimeout(t)
  }, [q, router])

  return (
    <>
      <Head>
        <title>Search — PaperTrail</title>
      </Head>
      <main className="crm-shell">
        <h1 className="crm-title" style={{ marginBottom: '1rem' }}>
          Search
        </h1>
        <input
          className="field-input"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Name, address, job or EST-/CO-/INV- number"
          aria-label="Search"
          autoFocus
        />
        {error ? <p className="wiz-error">{error}</p> : null}
        {hits && hits.length === 0 ? <p className="crm-empty">Nothing matches “{q.trim()}”.</p> : null}
        {hits && hits.length > 0 ? (
          <ul className="srch-list">
            {hits.map((h) => (
              <li key={`${h.kind}:${h.id}`}>
                <Link href={h.href} className="srch-hit">
                  <span className="srch-kind">{KIND_LABEL[h.kind] ?? h.kind}</span>
                  <strong>{h.label}</strong>
                  {h.detail ? <span className="srch-detail">{h.detail}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        ) : null}
      </main>
    </>
  )
}
