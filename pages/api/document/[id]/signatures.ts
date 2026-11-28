import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { requireUser } from '@/lib/auth-server'
import { routeParam } from '@/lib/api-params'
import {
  SIGNED_COPY_CLIENT_VERSION,
  SIGNED_COPY_EXECUTED_VERSION,
  acceptConsent,
  accessFromRequest,
  ensureSignedCopy,
  recordReview,
  signDocument,
  verifyDocumentSignatures,
  type SigningActor,
} from '@/lib/signature-server'

/**
 * Signatures on a document, for staff (C11).
 *
 * GET  — every signature, every signed copy, the audit trail, and a tamper report:
 *        the stored PDF is re-hashed and each signature's frozen hash compared, so
 *        an altered record surfaces as a warning rather than passing silently.
 *        Any role may read; crew on site may be the one asked "did they sign?".
 *
 * POST — the contractor's countersignature, owner/admin only, through the same
 *        consent → review → sign steps the client goes through:
 *          { step: 'consent' } | { step: 'review', sessionId, ... }
 *          | { step: 'sign', sessionId, signerName, method, ... }
 *          | { step: 'regenerate' }  — retry a signed copy whose generation failed
 */
export const config = {
  api: { bodyParser: { sizeLimit: '512kb' } },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store')
  const id = routeParam(req, 'id')
  if (!id) return res.status(400).json({ error: 'Invalid document id.' })

  if (req.method === 'GET') {
    const caller = await requireUser(req, res)
    if (!caller) return
    const report = await verifyDocumentSignatures(getServiceRoleClient(), {
      companyId: caller.companyId,
      documentId: id,
    })
    if (!report) return res.status(404).json({ error: 'Document not found.' })
    return res.status(200).json(report)
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  const caller = await requireUser(req, res, ['owner', 'admin'])
  if (!caller) return

  const db = getServiceRoleClient()
  // Tenancy re-checked on the service-role path (Law 2): the filter is the control.
  const { data: document } = await db
    .from('document')
    .select('id, kind')
    .eq('id', id)
    .eq('company_id', caller.companyId)
    .maybeSingle()
  if (!document) return res.status(404).json({ error: 'Document not found.' })

  const actor: SigningActor = {
    kind: 'contractor',
    userId: caller.id,
    companyId: caller.companyId,
    email: caller.email,
  }
  const access = accessFromRequest(req)
  const body = (req.body ?? {}) as Record<string, unknown>

  try {
    switch (body.step) {
      case 'consent': {
        const result = await acceptConsent(db, { actor, documentId: id, access })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json({ sessionId: result.sessionId })
      }
      case 'review': {
        const result = await recordReview(db, {
          actor,
          documentId: id,
          access,
          review: {
            sessionId: String(body.sessionId ?? ''),
            scrolledToEnd: body.scrolledToEnd === true,
            maxScrollPercent: Number(body.maxScrollPercent ?? 100),
            msOnDocument: Number(body.msOnDocument ?? 0),
          },
        })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json({ reviewedAt: result.reviewedAt })
      }
      case 'sign': {
        const result = await signDocument(db, {
          actor,
          documentId: id,
          access,
          input: {
            sessionId: String(body.sessionId ?? ''),
            signerName: body.signerName as string,
            // The countersigner's email is their account's, not something typed.
            signerEmail: caller.email,
            method: body.method as 'drawn' | 'typed',
            typedName: (body.typedName as string) ?? null,
            imageDataUrl: (body.imageDataUrl as string) ?? null,
            tzOffsetMinutes: typeof body.tzOffsetMinutes === 'number' ? body.tzOffsetMinutes : null,
            timeZone: typeof body.timeZone === 'string' ? body.timeZone : null,
          },
        })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json({
          signatureId: result.signature.id,
          signedCopyNumber: result.signedCopy?.number_text ?? null,
          signedCopyError: result.signedCopyError,
          email: result.email.status,
        })
      }
      case 'regenerate': {
        const report = await verifyDocumentSignatures(db, {
          companyId: caller.companyId,
          documentId: id,
        })
        const hasContractor = report?.signatures.some(
          (s) => s.signature.signer_role === 'contractor',
        )
        const results = []
        for (const version of hasContractor
          ? [SIGNED_COPY_CLIENT_VERSION, SIGNED_COPY_EXECUTED_VERSION]
          : [SIGNED_COPY_CLIENT_VERSION]) {
          results.push(
            await ensureSignedCopy(db, {
              companyId: caller.companyId,
              documentId: id,
              version,
              actorId: caller.id,
            }),
          )
        }
        const failed = results.find((r) => !r.ok)
        if (failed && !failed.ok) return res.status(409).json({ error: failed.error })
        return res.status(200).json({ ok: true })
      }
      default:
        return res.status(400).json({ error: 'Unknown signing step.' })
    }
  } catch (err) {
    console.error('[countersign] step failed', err)
    return res
      .status(500)
      .json({ error: err instanceof Error ? err.message : 'Countersignature failed.' })
  }
}
