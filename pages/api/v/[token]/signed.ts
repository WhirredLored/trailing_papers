import type { NextApiRequest, NextApiResponse } from 'next'
import { getServiceRoleClient } from '@/lib/supabase-server'
import { routeParam } from '@/lib/api-params'
import { recordShareLinkView } from '@/lib/share-server'
import { loadVerifiedDocumentBytes, sendDocumentPdf } from '@/lib/document-server'
import {
  SIGNED_COPY_CLIENT_VERSION,
  ensureSignedCopy,
  latestSignedCopy,
  loadSigningState,
} from '@/lib/signature-server'

/**
 * The signed copy for a share link's document (C11 step 4) — the most complete
 * one that exists: fully executed if the contractor has countersigned, otherwise
 * the client-signed copy.
 *
 * Logged as a view exactly like the unsigned PDF route (Law 7), and served only
 * after the stored bytes re-hash to their recorded value (Law 3 / 8). If the
 * client has signed but the copy is missing (generation failed after the
 * signature was recorded), it is generated here — idempotently — rather than
 * leaving the signer without the tamper-evident copy they are owed.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET')
    return res.status(405).json({ error: 'Method not allowed.' })
  }

  const token = routeParam(req, 'token')
  if (!token) return res.status(400).json({ error: 'Invalid link.' })

  const db = getServiceRoleClient()
  const forwarded = req.headers['x-forwarded-for']
  const ip =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : null) ||
    req.socket?.remoteAddress ||
    null
  const view = await recordShareLinkView(db, token, {
    ip,
    userAgent: req.headers['user-agent'] ?? null,
    referer: req.headers['referer'] ?? null,
  })

  if (view.status === 'revoked' || view.status === 'expired') {
    return res
      .status(410)
      .json({
        error: `This share link has ${view.status === 'revoked' ? 'been revoked' : 'expired'}.`,
      })
  }
  if (view.status !== 'active' || !view.documentId || !view.companyId) {
    return res.status(404).json({ error: 'Link not found.' })
  }

  const state = await loadSigningState(db, {
    companyId: view.companyId,
    documentId: view.documentId,
  })
  if (!state?.clientSignature)
    return res.status(404).json({ error: 'This document has not been signed yet.' })

  let copy = await latestSignedCopy(db, view.companyId, view.documentId)
  if (!copy) {
    const generated = await ensureSignedCopy(db, {
      companyId: view.companyId,
      documentId: view.documentId,
      version: SIGNED_COPY_CLIENT_VERSION,
      actorId: null,
    })
    if (!generated.ok)
      return res
        .status(502)
        .json({ error: 'The signed copy is not available yet. Please try again shortly.' })
    copy = generated.document
  }

  const result = await loadVerifiedDocumentBytes(db, copy)
  if (!result.ok) return res.status(result.status).json({ error: result.error })

  sendDocumentPdf(res, copy, result.bytes, 'private, no-store')
}
