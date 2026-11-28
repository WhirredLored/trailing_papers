import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { routeParam } from '@/lib/api-params'
import {
  acceptConsent,
  accessFromRequest,
  loadSigningState,
  lookupShareLink,
  recordReview,
  signDocument,
  type SigningActor,
} from '@/lib/signature-server'

/**
 * Client signing steps, authorized by share token (C11).
 *
 * POST { step: 'consent' }                                   → { sessionId }
 * POST { step: 'review', sessionId, scrolledToEnd, ... }     → { reviewedAt }
 * POST { step: 'sign', sessionId, signerName, signerEmail,
 *        method, typedName | imageDataUrl, tzOffsetMinutes,
 *        timeZone }                                          → { signature, signedCopy, email }
 *
 * No client account (Law 7): the token is the credential, and the server — not
 * the page — enforces that consent and review happened before a signature is
 * accepted. Signing needs connectivity by definition (Law 6); there is no queue.
 */
export const config = {
  api: { bodyParser: { sizeLimit: '512kb' } },
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).json({ error: 'Method not allowed.' })
  }
  res.setHeader('Cache-Control', 'no-store')

  const token = routeParam(req, 'token')
  if (!token) return res.status(400).json({ error: 'Invalid link.' })

  const db = getServiceRoleClient()
  const lookup = await lookupShareLink(db, token)
  if (lookup.status !== 'active') {
    const message =
      lookup.status === 'revoked'
        ? 'This link has been revoked. Contact the contractor for a new one.'
        : lookup.status === 'expired'
          ? 'This link has expired. Contact the contractor for a new one.'
          : 'Link not found.'
    return res.status(lookup.status === 'not_found' ? 404 : 410).json({ error: message })
  }

  const link = lookup.link
  const actor: SigningActor = { kind: 'client', link }
  const access = accessFromRequest(req)
  const body = (req.body ?? {}) as Record<string, unknown>

  const state = await loadSigningState(db, {
    companyId: link.company_id,
    documentId: link.document_id,
  })
  if (!state) return res.status(404).json({ error: 'Document not found.' })
  if (state.availability === 'signed') {
    return res.status(409).json({ error: 'This document has already been signed.' })
  }
  if (state.availability !== 'available') {
    return res.status(409).json({ error: state.reason ?? 'This document cannot be signed.' })
  }

  try {
    switch (body.step) {
      case 'consent': {
        const result = await acceptConsent(db, { actor, documentId: link.document_id, access })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res
          .status(200)
          .json({ sessionId: result.sessionId, consentVersion: result.consentVersion })
      }
      case 'review': {
        const result = await recordReview(db, {
          actor,
          documentId: link.document_id,
          access,
          review: {
            sessionId: String(body.sessionId ?? ''),
            scrolledToEnd: body.scrolledToEnd === true,
            maxScrollPercent: Number(body.maxScrollPercent ?? 0),
            msOnDocument: Number(body.msOnDocument ?? 0),
          },
        })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json({ reviewedAt: result.reviewedAt })
      }
      case 'sign': {
        const result = await signDocument(db, {
          actor,
          documentId: link.document_id,
          access,
          input: {
            sessionId: String(body.sessionId ?? ''),
            signerName: body.signerName as string,
            signerEmail: body.signerEmail as string,
            method: body.method as 'drawn' | 'typed',
            typedName: (body.typedName as string) ?? null,
            imageDataUrl: (body.imageDataUrl as string) ?? null,
            tzOffsetMinutes: typeof body.tzOffsetMinutes === 'number' ? body.tzOffsetMinutes : null,
            timeZone: typeof body.timeZone === 'string' ? body.timeZone : null,
          },
        })
        if (!result.ok) return res.status(result.status).json({ error: result.error })
        return res.status(200).json({
          signedAt: result.signature.signed_at,
          signerName: result.signature.signer_name,
          signerEmail: result.signature.signer_email,
          signedCopyNumber: result.signedCopy?.number_text ?? null,
          signedCopySha256: result.signedCopy?.sha256 ?? null,
          signedCopyError: result.signedCopyError,
          email: result.email.status,
        })
      }
      default:
        return res.status(400).json({ error: 'Unknown signing step.' })
    }
  } catch (err) {
    console.error('[sign] step failed', err)
    return res
      .status(500)
      .json({ error: 'Something went wrong. Nothing was signed; please try again.' })
  }
}
