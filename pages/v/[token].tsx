import type { GetServerSideProps, GetServerSidePropsContext } from 'next'
import Head from 'next/head'
import { getServiceRoleClient } from '@/lib/supabase-server'
import {
  resolveShareLink,
  type ClientDocumentPayload,
  type ShareLinkStatus,
} from '@/lib/share-server'
import ClientDocumentBody from '@/components/ClientDocumentBody'
import { formatDateStable } from '@/lib/dates'
import { loadSigningState, type SigningAvailability } from '@/lib/signature-server'

/**
 * Public client-facing document viewer (C10).
 *
 * Requirements:
 *   - Fast and legible on a bad LTE connection.
 *   - Zero client-side JavaScript shipped (`unstable_runtimeJS: false`).
 *   - Constant-time token lookup via database hash.
 *   - Inactive (expired/revoked) links show polite contact page instead of 404/crash.
 *   - Zero app chrome, zero login prompts, zero internal margins/costs.
 */
export const config = {
  unstable_runtimeJS: false,
}

interface InactiveProps {
  active: false
  status: ShareLinkStatus
  contractor: {
    name: string
    phone: string | null
    email: string | null
  } | null
}

export interface SigningSummary {
  availability: SigningAvailability
  reason: string | null
  signedAt: string | null
  signerName: string | null
  countersigned: boolean
}

interface ActiveProps {
  active: true
  document: ClientDocumentPayload
  signing: SigningSummary
}

type PageProps = InactiveProps | ActiveProps

export const getServerSideProps: GetServerSideProps<PageProps> = async (
  context: GetServerSidePropsContext,
) => {
  const token = typeof context.params?.token === 'string' ? context.params.token : ''
  if (!token) {
    return {
      props: {
        active: false,
        status: 'not_found',
        contractor: null,
      },
    }
  }

  const forwarded = context.req.headers['x-forwarded-for']
  const forwardedIp = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : null
  const ip = forwardedIp || context.req.socket?.remoteAddress || null
  const userAgent = context.req.headers['user-agent'] ?? null
  const referer = context.req.headers['referer'] ?? null

  const result = await resolveShareLink(getServiceRoleClient(), token, {
    ip,
    userAgent,
    referer,
  })

  if (!result.ok) {
    return {
      props: {
        active: false,
        status: result.status,
        contractor: result.contractor ?? null,
      },
    }
  }

  const state = await loadSigningState(getServiceRoleClient(), {
    companyId: result.companyId,
    documentId: result.documentId,
  })

  return {
    props: {
      active: true,
      document: result.document,
      signing: {
        availability: state?.availability ?? 'unavailable',
        reason: state?.reason ?? null,
        signedAt: state?.clientSignature?.signed_at ?? null,
        signerName: state?.clientSignature?.signer_name ?? null,
        countersigned: Boolean(state?.contractorSignature),
      },
    },
  }
}

export default function ClientDocumentView(props: PageProps) {
  if (!props.active) {
    const { status, contractor } = props
    const heading =
      status === 'revoked'
        ? 'This link has been updated or revoked'
        : status === 'expired'
          ? 'This link has expired'
          : 'This link is no longer active'

    return (
      <div className="share-view-wrapper">
        <Head>
          <title>{heading} — PaperTrail</title>
          <meta name="viewport" content="width=device-width, initial-scale=1" />
        </Head>
        <main className="share-inactive-card">
          <div className="share-inactive-icon" aria-hidden="true">
            <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <line x1="12" y1="8" x2="12" y2="12" />
              <line x1="12" y1="16" x2="12.01" y2="16" />
            </svg>
          </div>
          <h1>{heading}</h1>
          <p className="share-inactive-msg">
            The document you are trying to view is no longer available at this address.
            {contractor ? ` Please reach out to ${contractor.name} directly for an updated link or copy.` : ' Please contact your contractor directly.'}
          </p>
          {contractor && (
            <div className="share-contact-box">
              <h2>{contractor.name}</h2>
              {contractor.phone && (
                <p>
                  <strong>Phone:</strong>{' '}
                  <a href={`tel:${contractor.phone.replace(/[^0-9+]/g, '')}`}>{contractor.phone}</a>
                </p>
              )}
              {contractor.email && (
                <p>
                  <strong>Email:</strong>{' '}
                  <a href={`mailto:${contractor.email}`}>{contractor.email}</a>
                </p>
              )}
            </div>
          )}
        </main>
      </div>
    )
  }

  const { document, signing } = props
  const pdfDownloadUrl = `/api/v/${document.rawToken}/pdf`
  const signUrl = `/v/${document.rawToken}/sign`
  const signedUrl = `/api/v/${document.rawToken}/signed`

  return (
    <div className="share-view-wrapper">
      <Head>
        <title>
          {document.documentTitle} {document.documentNumber} — {document.letterhead.companyName}
        </title>
        <meta name="viewport" content="width=device-width, initial-scale=1" />
      </Head>

      {/* Top action bar */}
      <header className="share-top-bar">
        <div className="share-top-bar-inner">
          <span className="share-top-contractor">{document.letterhead.companyName}</span>
          <a href={pdfDownloadUrl} download className="btn-download-pdf">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
            Download PDF
          </a>
        </div>
      </header>

      {/* Signing status — a plain link, because this page ships no JavaScript. */}
      {signing.availability === 'available' && (
        <div className="share-sign-banner">
          <div className="share-sign-banner-inner">
            <p>
              <strong>Ready to approve?</strong> Review and sign this{' '}
              {document.documentTitle.toLowerCase()} online. It takes about a minute and needs an
              internet connection.
            </p>
            <a href={signUrl} className="btn-sign">
              Review &amp; sign
            </a>
          </div>
        </div>
      )}
      {signing.availability === 'signed' && (
        <div className="share-sign-banner share-sign-banner--done">
          <div className="share-sign-banner-inner">
            <p>
              <strong>
                Signed{signing.signerName ? ` by ${signing.signerName}` : ''}
                {signing.signedAt ? ` on ${formatDateStable(signing.signedAt)}` : ''}.
              </strong>{' '}
              {signing.countersigned
                ? 'Countersigned by the contractor.'
                : 'Awaiting the contractor’s countersignature.'}
            </p>
            <a href={signedUrl} className="btn-sign">
              Signed copy (PDF)
            </a>
          </div>
        </div>
      )}

      {/* Document Sheet */}
      <main className="share-document-sheet">
        <ClientDocumentBody document={document} />
      </main>
    </div>
  )
}
