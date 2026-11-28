/**
 * Versioned e-signature disclosures (C11).
 *
 * The signature row stores only the VERSION a signer saw; the text behind that
 * version lives here, in the repository's history. That is what lets a contractor
 * prove months later exactly which disclosure a client accepted. So the rule is:
 * if any character of a text below changes, its version string changes with it.
 * lib/esign.test.ts enforces that by pinning each text's sha256 — editing a text
 * without bumping its version fails the suite.
 *
 * Mechanics only. This is the ESIGN/UETA consumer disclosure in plain terms (what
 * "electronic" means here, how to get paper, how to withdraw), not legal advice and
 * not contract language. Terms of the work itself are the contractor's own,
 * attorney-approved text and arrive on the document, not from this file.
 *
 * Dependency-free on purpose: the public signing page imports it, and that page's
 * bundle is load-bearing for "fast on bad LTE".
 */

export const ESIGN_CONSENT_VERSION = 'esign-consent-v1-2026-11-28'

export const ESIGN_CONSENT_TEXT = [
  'Consent to use electronic records and signatures.',
  'By checking the box below, you agree to receive this document electronically and to sign it electronically. Your electronic signature will have the same effect as a handwritten signature on paper.',
  'You may ask the contractor named on this document for a paper copy at any time, at no charge, using the phone number or email address shown on it.',
  'You may withdraw this consent before you sign by closing this page without signing and contacting the contractor. Withdrawing consent does not affect anything you signed before withdrawing.',
  'This consent applies only to the document shown on this page.',
  'To view and keep this document you need a device with a current web browser and the ability to open or save PDF files. After you sign, you can download the signed copy, and a copy is sent to the email address you enter.',
  'If your email address changes, tell the contractor directly.',
].join('\n\n')

export const INTENT_STATEMENT_VERSION = 'intent-v1-2026-11-28'

export const INTENT_STATEMENT = 'By signing, I agree to the terms of this document.'

/** The contractor's countersignature carries its own statement, versioned the same way. */
export const COUNTERSIGN_INTENT_VERSION = 'countersign-intent-v1-2026-11-28'

export const COUNTERSIGN_INTENT_STATEMENT =
  'By countersigning, I accept this signed document on behalf of the contractor named on it.'

/** Shared limits, so the browser and the server reject the same input. */
export const SIGNER_NAME_MAX = 200
export const SIGNER_EMAIL_MAX = 320
/** A drawn signature PNG; a phone canvas at 2x density lands well under this. */
export const SIGNATURE_IMAGE_MAX_BYTES = 300_000

/** A signing session older than this must start over from consent. */
export const SIGNING_SESSION_MAX_AGE_MS = 6 * 60 * 60 * 1000

export function isPlausibleEmail(value: string): boolean {
  const v = value.trim()
  return v.length >= 3 && v.length <= SIGNER_EMAIL_MAX && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
}
