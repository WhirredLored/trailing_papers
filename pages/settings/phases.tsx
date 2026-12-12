import { useCallback, useEffect, useState } from 'react'
import Head from 'next/head'
import Link from 'next/link'
import { authHeaders, getBrowserClient } from '@/lib/supabase-browser'
import type { TemplateWithItems } from '@/lib/phase'

/**
 * Phase templates (C15 item 2).
 *
 * A template is a company's usual sequence of work. Applying one to a project
 * COPIES its phases — editing or deleting a template here never changes a
 * project it was already applied to.
 */

interface Draft {
  id: string | null
  name: string
  items: string[]
}

export default function PhaseTemplatesPage() {
  const [templates, setTemplates] = useState<TemplateWithItems[] | null>(null)
  const [canManage, setCanManage] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const {
      data: { session },
    } = await getBrowserClient().auth.getSession()
    const role = session?.user?.app_metadata?.role
    setCanManage(role === 'owner' || role === 'admin')
    const headers = await authHeaders()
    if (!headers) return setError('Your session expired. Sign in again.')
    const res = await fetch('/api/phase-template', { headers })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return setError(body.error ?? 'Could not load templates.')
    setTemplates((body as { templates: TemplateWithItems[] }).templates)
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  async function send(method: string, path: string, body?: unknown) {
    setBusy(true)
    setError(null)
    try {
      const headers = await authHeaders()
      if (!headers) throw new Error('Your session expired. Sign in again.')
      const res = await fetch(path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.error ?? 'Not saved.')
      setDraft(null)
      await load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Not saved.')
    } finally {
      setBusy(false)
    }
  }

  function move(i: number, by: number) {
    if (!draft) return
    const j = i + by
    if (j < 0 || j >= draft.items.length) return
    const items = [...draft.items]
    ;[items[i], items[j]] = [items[j]!, items[i]!]
    setDraft({ ...draft, items })
  }

  return (
    <>
      <Head>
        <title>Phase templates — PaperTrail</title>
      </Head>
      <main className="crm-shell">
        <div className="crm-header">
          <Link href="/settings/company" className="crm-back-link">
            ← Settings
          </Link>
          <h1 className="crm-title">Phase templates</h1>
          <p className="field-hint">
            Your usual order of work. Applying a template copies its phases onto a project; later
            edits here do not change projects already set up.
          </p>
        </div>

        {error && <p className="auth-error">{error}</p>}
        {!templates ? (
          <p className="settings-loading">Loading...</p>
        ) : (
          <>
            {templates.length === 0 && <p className="crm-empty">No templates.</p>}
            <div className="crm-list">
              {templates.map((t) => (
                <div key={t.id} className="settings-section">
                  <div className="crm-section-header">
                    <h2 className="settings-section-title">{t.name}</h2>
                    {canManage && (
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={busy}
                        onClick={() =>
                          setDraft({ id: t.id, name: t.name, items: t.items.map((i) => i.name) })
                        }
                      >
                        Edit
                      </button>
                    )}
                  </div>
                  <p className="field-hint">{t.items.map((i) => i.name).join(' → ')}</p>
                </div>
              ))}
            </div>
            {canManage && !draft && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setDraft({ id: null, name: '', items: [''] })}
              >
                New template
              </button>
            )}
          </>
        )}

        {draft && (
          <div className="settings-section ph-template-edit">
            <h2 className="settings-section-title">
              {draft.id ? 'Edit template' : 'New template'}
            </h2>
            <label className="field-label">
              Name
              <input
                className="field-input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <ol className="ph-template-items">
              {draft.items.map((item, i) => (
                <li key={i}>
                  <input
                    className="field-input"
                    aria-label={`Phase ${i + 1}`}
                    value={item}
                    onChange={(e) => {
                      const items = [...draft.items]
                      items[i] = e.target.value
                      setDraft({ ...draft, items })
                    }}
                  />
                  <button
                    type="button"
                    className="btn-sm"
                    aria-label="Move up"
                    onClick={() => move(i, -1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="btn-sm"
                    aria-label="Move down"
                    onClick={() => move(i, 1)}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="btn-danger-sm"
                    aria-label="Remove"
                    onClick={() =>
                      setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) })
                    }
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ol>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setDraft({ ...draft, items: [...draft.items, ''] })}
            >
              + Add phase
            </button>
            <div className="ph-edit-actions">
              <button
                type="button"
                className="btn-primary"
                disabled={busy}
                onClick={() =>
                  void send(
                    draft.id ? 'PUT' : 'POST',
                    draft.id ? `/api/phase-template/${draft.id}` : '/api/phase-template',
                    {
                      name: draft.name,
                      items: draft.items,
                    },
                  )
                }
              >
                {busy ? 'Saving…' : 'Save template'}
              </button>
              <button type="button" className="btn-secondary" onClick={() => setDraft(null)}>
                Cancel
              </button>
              {draft.id && (
                <button
                  type="button"
                  className="btn-danger-outline"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Delete this template? Projects already using it keep their phases.',
                      )
                    ) {
                      void send('DELETE', `/api/phase-template/${draft.id}`)
                    }
                  }}
                >
                  Delete template
                </button>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  )
}
