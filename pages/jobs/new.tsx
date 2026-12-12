import { useEffect, useMemo, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { useRouter } from 'next/router'
import Wizard, { Choice } from '@/components/Wizard'
import { authHeaders } from '@/lib/supabase-browser'

/**
 * New job: client → address → job → phases → review. Nothing is written until the
 * last step, then client (if new), property (if new), project and phases are created
 * in that order.
 */

type Client = { id: string; name: string; company_name: string | null }
type Property = { id: string; address_line1: string; city: string | null }
type Template = { id: string; name: string; items: { id: string; name: string }[] }

const NEW = '__new__'

export default function NewJobWizard() {
  const router = useRouter()
  const [clients, setClients] = useState<Client[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [properties, setProperties] = useState<Property[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  // Step 1 — client
  const [clientId, setClientId] = useState<string>('')
  const [search, setSearch] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  // Step 2 — address
  const [propertyId, setPropertyId] = useState<string>(NEW)
  const [addr, setAddr] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState('IA')
  const [zip, setZip] = useState('')
  const [access, setAccess] = useState('')
  // Step 3 — job
  const [title, setTitle] = useState('')
  const [scope, setScope] = useState('')
  const [start, setStart] = useState('')
  // Step 4 — phases
  const [templateId, setTemplateId] = useState<string>('')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<{ projectId: string } | null>(null)
  // Ids already written by a finish() that failed part-way, so a retry never duplicates them.
  const [made, setMade] = useState<{ client?: string; property?: string; project?: string }>({})

  useEffect(() => {
    void (async () => {
      const h = await authHeaders()
      if (!h) {
        void router.replace('/auth/login?next=/jobs/new')
        return
      }
      const [c, t] = await Promise.all([
        fetch('/api/client', { headers: h }),
        fetch('/api/phase-template', { headers: h }),
      ])
      if (!c.ok || !t.ok) {
        setLoadError('Could not load your clients and phase templates. Check your signal.')
        return
      }
      setClients(await c.json())
      setTemplates((await t.json()).templates ?? [])
    })()
  }, [router])

  // Started from a client page: preselect that client.
  useEffect(() => {
    const q = router.query.client_id
    if (typeof q === 'string' && clients.some((c) => c.id === q)) setClientId(q)
  }, [router.query.client_id, clients])

  useEffect(() => {
    setProperties([])
    setPropertyId(NEW)
    if (!clientId || clientId === NEW) return
    void (async () => {
      const h = await authHeaders()
      if (!h) return
      const r = await fetch(`/api/property?client_id=${clientId}`, { headers: h })
      if (r.ok) {
        const list: Property[] = await r.json()
        setProperties(list)
        if (list[0]) setPropertyId(list[0].id)
      }
    })()
  }, [clientId])

  const matches = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = q
      ? clients.filter((c) => `${c.name} ${c.company_name ?? ''}`.toLowerCase().includes(q))
      : clients
    return list.slice(0, 8)
  }, [clients, search])

  const client = clients.find((c) => c.id === clientId)
  const property = properties.find((p) => p.id === propertyId)
  const template = templates.find((t) => t.id === templateId)
  const isNewClient = clientId === NEW

  async function finish() {
    setBusy(true)
    setError(null)
    try {
      const h = await authHeaders()
      if (!h) throw new Error('Your session expired. Sign in again.')
      const json = { ...h, 'Content-Type': 'application/json' }
      const post = async (url: string, body: unknown) => {
        const r = await fetch(url, { method: 'POST', headers: json, body: JSON.stringify(body) })
        const b = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(b.error ?? `Could not save (${r.status}).`)
        return b
      }

      let cid = made.client ?? clientId
      if (isNewClient && !made.client) {
        // The duplicate guard was already shown on step 1; the owner chose "new".
        const c = await post('/api/client?force=true', {
          name: name.trim(),
          emails: email.trim() ? [email.trim()] : [],
          phones: phone.trim() ? [phone.trim()] : [],
        })
        cid = c.id
        setMade((m) => ({ ...m, client: c.id }))
      }
      let pid = made.property ?? propertyId
      if (pid === NEW) {
        const p = await post('/api/property', {
          client_id: cid,
          address_line1: addr.trim(),
          city: city.trim(),
          state: state.trim(),
          zip: zip.trim(),
          access_notes: access.trim(),
        })
        pid = p.id
        setMade((m) => ({ ...m, property: p.id }))
      }
      let projectId = made.project
      if (!projectId) {
        const proj = await post('/api/project', {
          property_id: pid,
          title: title.trim(),
          scope_summary: scope.trim(),
          start_date: start || null,
        })
        projectId = proj.id as string
        setMade((m) => ({ ...m, project: projectId }))
      }
      if (templateId) await post(`/api/project/${projectId}/phases`, { template_id: templateId })
      setCreated({ projectId })
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.')
    } finally {
      setBusy(false)
    }
  }

  function startEstimate() {
    if (created) void router.push(`/estimates/new?project_id=${created.projectId}`)
  }

  const dupe =
    isNewClient && name.trim().length > 1
      ? clients.find((c) => c.name.toLowerCase().includes(name.trim().toLowerCase()))
      : undefined

  if (created) {
    return (
      <main className="wiz-shell">
        <Head>
          <title>Job created — PaperTrail</title>
        </Head>
        <p className="wiz-kicker">New job</p>
        <h1 className="wiz-title">Job created</h1>
        <p className="wiz-hint">
          {title}
          {template ? ` · ${template.items.length} phases from “${template.name}”` : ''}
        </p>
        <div className="wiz-done" style={{ marginTop: '1.25rem' }}>
          <button type="button" className="wiz-btn wiz-btn--next" onClick={startEstimate}>
            Start the estimate
          </button>
          <Link href={`/projects/${created.projectId}`} className="wiz-btn wiz-btn--back wiz-link">
            Open the job
          </Link>
        </div>
      </main>
    )
  }

  return (
    <>
      <Head>
        <title>New job — PaperTrail</title>
      </Head>
      {loadError ? (
        <main className="wiz-shell">
          <p className="wiz-error">{loadError}</p>
        </main>
      ) : (
        <Wizard
          title="New job"
          finishLabel="Create job"
          busy={busy}
          error={error}
          onFinish={() => void finish()}
          onCancel={() => router.back()}
          steps={[
            {
              title: 'Who is it for?',
              hint: 'Pick an existing client or add a new one.',
              blocker: !clientId
                ? 'Pick a client or choose “New client”.'
                : isNewClient && name.trim().length < 2
                  ? 'Enter the client’s name.'
                  : null,
              content: (
                <>
                  {clients.length > 0 ? (
                    <input
                      className="field-input"
                      placeholder="Search clients"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      aria-label="Search clients"
                    />
                  ) : null}
                  {matches.map((c) => (
                    <Choice
                      key={c.id}
                      selected={clientId === c.id}
                      onSelect={() => setClientId(c.id)}
                      title={c.name}
                      detail={c.company_name ?? undefined}
                    />
                  ))}
                  <Choice
                    selected={isNewClient}
                    onSelect={() => setClientId(NEW)}
                    title="+ New client"
                  />
                  {isNewClient ? (
                    <>
                      <label className="field-label" htmlFor="nj-name">
                        Name
                      </label>
                      <input
                        id="nj-name"
                        className="field-input"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        autoComplete="name"
                        autoFocus
                      />
                      {dupe ? (
                        <p className="wiz-hint">
                          You already have “{dupe.name}”.{' '}
                          <button
                            type="button"
                            className="auth-link"
                            style={{ background: 'none', border: 0, padding: 0 }}
                            onClick={() => setClientId(dupe.id)}
                          >
                            Use them instead
                          </button>
                        </p>
                      ) : null}
                      <label className="field-label" htmlFor="nj-phone">
                        Phone (optional)
                      </label>
                      <input
                        id="nj-phone"
                        className="field-input"
                        type="tel"
                        inputMode="tel"
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                      />
                      <label className="field-label" htmlFor="nj-email">
                        Email (optional — needed to send estimates)
                      </label>
                      <input
                        id="nj-email"
                        className="field-input"
                        type="email"
                        inputMode="email"
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                      />
                    </>
                  ) : null}
                </>
              ),
            },
            {
              title: 'Where is the job?',
              hint: properties.length
                ? `${client?.name ?? 'This client'} has ${properties.length} address${properties.length > 1 ? 'es' : ''} on file.`
                : 'The job address.',
              blocker:
                propertyId === NEW && addr.trim().length < 3 ? 'Enter the street address.' : null,
              content: (
                <>
                  {properties.map((p) => (
                    <Choice
                      key={p.id}
                      selected={propertyId === p.id}
                      onSelect={() => setPropertyId(p.id)}
                      title={p.address_line1}
                      detail={p.city ?? undefined}
                    />
                  ))}
                  {properties.length > 0 ? (
                    <Choice
                      selected={propertyId === NEW}
                      onSelect={() => setPropertyId(NEW)}
                      title="+ A different address"
                    />
                  ) : null}
                  {propertyId === NEW ? (
                    <>
                      <label className="field-label" htmlFor="nj-addr">
                        Street address
                      </label>
                      <input
                        id="nj-addr"
                        className="field-input"
                        value={addr}
                        onChange={(e) => setAddr(e.target.value)}
                        autoComplete="street-address"
                      />
                      <label className="field-label" htmlFor="nj-city">
                        City
                      </label>
                      <input
                        id="nj-city"
                        className="field-input"
                        value={city}
                        onChange={(e) => setCity(e.target.value)}
                        autoComplete="address-level2"
                      />
                      <div
                        style={{ display: 'grid', gridTemplateColumns: '1fr 2fr', gap: '0.75rem' }}
                      >
                        <div>
                          <label className="field-label" htmlFor="nj-state">
                            State
                          </label>
                          <input
                            id="nj-state"
                            className="field-input"
                            value={state}
                            onChange={(e) => setState(e.target.value.toUpperCase().slice(0, 2))}
                          />
                        </div>
                        <div>
                          <label className="field-label" htmlFor="nj-zip">
                            ZIP
                          </label>
                          <input
                            id="nj-zip"
                            className="field-input"
                            inputMode="numeric"
                            value={zip}
                            onChange={(e) => setZip(e.target.value)}
                            autoComplete="postal-code"
                          />
                        </div>
                      </div>
                      <label className="field-label" htmlFor="nj-access">
                        Access notes (gate code, dog, parking — optional)
                      </label>
                      <textarea
                        id="nj-access"
                        className="field-input"
                        rows={2}
                        value={access}
                        onChange={(e) => setAccess(e.target.value)}
                      />
                    </>
                  ) : null}
                </>
              ),
            },
            {
              title: 'What’s the job?',
              hint: 'A short name you’ll recognise on the job list.',
              blocker: title.trim().length < 2 ? 'Give the job a name.' : null,
              content: (
                <>
                  <label className="field-label" htmlFor="nj-title">
                    Job name
                  </label>
                  <input
                    id="nj-title"
                    className="field-input"
                    placeholder="e.g. Re-side house + new windows"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                  <label className="field-label" htmlFor="nj-scope">
                    Scope notes (optional)
                  </label>
                  <textarea
                    id="nj-scope"
                    className="field-input"
                    rows={3}
                    value={scope}
                    onChange={(e) => setScope(e.target.value)}
                  />
                  <label className="field-label" htmlFor="nj-start">
                    Planned start (optional)
                  </label>
                  <input
                    id="nj-start"
                    className="field-input"
                    type="date"
                    value={start}
                    onChange={(e) => setStart(e.target.value)}
                  />
                </>
              ),
            },
            {
              title: 'Which phases?',
              hint: 'Copies a phase list onto the job. You can add, rename or remove phases later.',
              content: (
                <>
                  {templates.map((t) => (
                    <Choice
                      key={t.id}
                      selected={templateId === t.id}
                      onSelect={() => setTemplateId(t.id)}
                      title={t.name}
                      detail={t.items.map((i) => i.name).join(' → ')}
                    />
                  ))}
                  <Choice
                    selected={templateId === ''}
                    onSelect={() => setTemplateId('')}
                    title="No phases yet"
                    detail="Add them on the job later."
                  />
                </>
              ),
            },
            {
              title: 'Look right?',
              content: (
                <dl className="wiz-summary">
                  <div>
                    <dt>Client</dt>
                    <dd>{isNewClient ? `${name.trim()} (new)` : client?.name}</dd>
                  </div>
                  <div>
                    <dt>Address</dt>
                    <dd>
                      {propertyId === NEW
                        ? `${addr.trim()}${city.trim() ? `, ${city.trim()}` : ''} (new)`
                        : property?.address_line1}
                    </dd>
                  </div>
                  <div>
                    <dt>Job</dt>
                    <dd>{title.trim()}</dd>
                  </div>
                  <div>
                    <dt>Phases</dt>
                    <dd>{template ? `${template.name} (${template.items.length})` : 'None yet'}</dd>
                  </div>
                </dl>
              ),
            },
          ]}
        />
      )}
    </>
  )
}
