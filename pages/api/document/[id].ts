import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import { loadVerifiedDocumentBytes, sendDocumentPdf } from '@/lib/document-server'

/**
 * Download a stored document, authorized by session (C09 item 5).
 *
 * Staff only, and only their own company's documents. Public token access for
 * clients — no account, unguessable link, access logged — is C10's job and
 * deliberately not bolted on here (Law 7 wants that logged, which needs the
 * share-link table C10 introduces).
 *
 * The bytes are streamed THROUGH this route rather than handed out as a signed
 * storage URL. A signed URL is a bearer token in a query string: it outlives the
 * session, survives in history and chat logs, and cannot be revoked. Proxying
 * costs a hop and keeps every retrieval behind a live session check.
 *
 * Any role may download. Crew standing on site needs the estimate they are
 * working from, and the document is already the client-facing artifact — it
 * carries no cost or margin figures, which is what `internal_notes` and the
 * profitability columns are for, and neither is rendered.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  const caller = await requireUser(req, res)
  if (!caller) return

  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Invalid document id.' })

  const db = getServiceRoleClient()

  // Tenancy is re-checked here even though storage RLS also scopes the path: this
  // client holds the service-role key and bypasses RLS, so the filter IS the
  // control on this path (Law 2 — re-check in every route).
  const { data: document, error } = await db
    .from('document')
    .select('*')
    .eq('id', id)
    .eq('company_id', caller.companyId)
    .maybeSingle()

  if (error) return res.status(500).json({ error: error.message })
  if (!document) return res.status(404).json({ error: 'Document not found.' })
  // C19: an evidence packet can carry costs and margins, and is the whole file
  // on a job — owner/admin only, like the routes that make it.
  if (document.kind === 'evidence_packet' && caller.role === 'crew') {
    return res.status(404).json({ error: 'Document not found.' })
  }

  // Tamper evidence, checked on the way out (Law 3 / Law 8). If the stored bytes
  // no longer hash to what was recorded at generation, something replaced the
  // file — so refuse to serve it rather than pass off an altered document as the
  // one that was issued. This is the entire reason the hash is stored. Shared
  // with the public token route (pages/api/v/[token]/pdf.ts) so this check
  // cannot drift between the two document-serving paths.
  const result = await loadVerifiedDocumentBytes(db, document)
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error })
  }

  // A frozen document never changes, so it is safe to cache hard — privately,
  // since it is client data behind a session.
  sendDocumentPdf(res, document, result.bytes, 'private, max-age=31536000, immutable')
}
