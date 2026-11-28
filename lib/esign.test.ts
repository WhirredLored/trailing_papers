/**
 * C11 unit tests — disclosures, input validation, certificate content, and the
 * determinism of the signed copy. No database; the live half is
 * lib/signature-db.test.ts.
 */

import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import {
  COUNTERSIGN_INTENT_STATEMENT,
  COUNTERSIGN_INTENT_VERSION,
  ESIGN_CONSENT_TEXT,
  ESIGN_CONSENT_VERSION,
  INTENT_STATEMENT,
  INTENT_STATEMENT_VERSION,
} from './esign'
import { formatSigningInstant, formatUtcOffset } from './dates'
import { parseSignatureImage, validateSignerInput } from './signature-server'
import {
  certificateRows,
  pdfPageCount,
  renderSignedCopyPdf,
  type CertificateEntry,
  type SignedCopyModel,
} from './signature-pdf'

const sha = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex')

// A real 1x1 PNG.
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
const PNG_DATA_URL = `data:image/png;base64,${PNG_1X1.toString('base64')}`

describe('versioned disclosures', () => {
  // If one of these fails, a disclosure's text changed. Bump its *_VERSION
  // constant in lib/esign.ts and then update the pinned hash here — the version a
  // signer saw has to identify exactly one text, forever.
  it('pins the consent text to its version', () => {
    expect(ESIGN_CONSENT_VERSION).toBe('esign-consent-v1-2026-11-28')
    expect(sha(ESIGN_CONSENT_TEXT)).toBe(
      'a1b99e9516375d00e0d752f4f88ed7a6cd9e8d3323a294e71309e9fea03fb2e8',
    )
  })

  it('pins the intent statements to their versions', () => {
    expect(INTENT_STATEMENT).toBe('By signing, I agree to the terms of this document.')
    expect(INTENT_STATEMENT_VERSION).toBe('intent-v1-2026-11-28')
    expect(sha(INTENT_STATEMENT)).toBe(
      '4528fb628fbdbe8068e86ea50277b8c6e42aa0dffabb0eaec92d180ceeef1489',
    )
    expect(COUNTERSIGN_INTENT_VERSION).toBe('countersign-intent-v1-2026-11-28')
    expect(sha(COUNTERSIGN_INTENT_STATEMENT)).toBe(
      '00b32c0b6c9b7f0bef77ab476459177356d57a1f468c2c6670795e9d84020368',
    )
  })

  it('covers the ESIGN consumer-disclosure mechanics', () => {
    const t = ESIGN_CONSENT_TEXT.toLowerCase()
    expect(t).toContain('paper copy')
    expect(t).toContain('withdraw')
    expect(t).toContain('pdf')
    expect(t).toContain('email')
  })
})

describe('signing instant formatting', () => {
  it('formats UTC and the signer-local time from an offset, without Intl', () => {
    const f = formatSigningInstant('2026-11-28T19:03:22.123Z', -300, 'America/New_York')
    expect(f.utc).toBe('2026-11-28 19:03:22 UTC')
    expect(f.local).toBe('2026-11-28 14:03:22 UTC-05:00 (America/New_York)')
  })

  it('handles half-hour zones and date rollover', () => {
    expect(formatSigningInstant('2026-11-28T20:00:00Z', 330, null).local).toBe(
      '2026-11-29 01:30:00 UTC+05:30',
    )
    expect(formatUtcOffset(0)).toBe('+00:00')
  })

  it('omits the local line when the device did not report an offset', () => {
    expect(formatSigningInstant('2026-11-28T19:03:22Z', null, null).local).toBeNull()
  })
})

describe('signature input validation', () => {
  it('accepts a real PNG data URL', () => {
    const r = parseSignatureImage(PNG_DATA_URL)
    expect(r.ok).toBe(true)
  })

  it('rejects non-PNG images, junk, and oversized images', () => {
    expect(parseSignatureImage('data:image/jpeg;base64,/9j/4AAQ').ok).toBe(false)
    expect(
      parseSignatureImage(
        `data:image/png;base64,${Buffer.from('GIF89a'.repeat(20)).toString('base64')}`,
      ).ok,
    ).toBe(false)
    expect(parseSignatureImage('data:image/png;base64,***').ok).toBe(false)
    const huge = Buffer.concat([PNG_1X1, Buffer.alloc(400_000)])
    expect(parseSignatureImage(`data:image/png;base64,${huge.toString('base64')}`).ok).toBe(false)
  })

  it('requires a name, a plausible email, and a signature matching the method', () => {
    const base = { sessionId: 'x', signerName: 'Pat Client', signerEmail: 'pat@example.com' }
    expect(validateSignerInput({ ...base, method: 'typed', typedName: 'Pat Client' }).ok).toBe(true)
    expect(validateSignerInput({ ...base, method: 'drawn', imageDataUrl: PNG_DATA_URL }).ok).toBe(
      true,
    )
    expect(
      validateSignerInput({ ...base, signerName: '  ', method: 'typed', typedName: 'P' }).ok,
    ).toBe(false)
    expect(
      validateSignerInput({ ...base, signerEmail: 'not-an-email', method: 'typed', typedName: 'P' })
        .ok,
    ).toBe(false)
    expect(validateSignerInput({ ...base, method: 'typed', typedName: '' }).ok).toBe(false)
    expect(validateSignerInput({ ...base, method: 'drawn', imageDataUrl: null }).ok).toBe(false)
  })

  it('normalizes email case and discards an implausible timezone', () => {
    const r = validateSignerInput({
      sessionId: 'x',
      signerName: 'Pat',
      signerEmail: 'Pat@Example.COM',
      method: 'typed',
      typedName: 'Pat',
      tzOffsetMinutes: 99999,
      timeZone: 'bad zone; drop table',
    })
    expect(r.ok && r.signer.signerEmail).toBe('pat@example.com')
    expect(r.ok && r.signer.tzOffsetMinutes).toBeNull()
    expect(r.ok && r.signer.timeZone).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Certificate
// ---------------------------------------------------------------------------

const SOURCE_SHA = 'a'.repeat(64)

function entry(overrides: Partial<CertificateEntry> = {}): CertificateEntry {
  return {
    signatureId: '11111111-2222-3333-4444-555555555555',
    signerRole: 'client',
    signerName: 'Pat Client',
    signerEmail: 'pat@example.com',
    method: 'drawn',
    signedAtISO: '2026-11-28T19:03:22.000Z',
    tzOffsetMinutes: -300,
    timeZone: 'America/New_York',
    ip: '203.0.113.7',
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    consentVersion: ESIGN_CONSENT_VERSION,
    consentAcceptedAtISO: '2026-11-28T19:01:00.000Z',
    consentSha256: sha(ESIGN_CONSENT_TEXT),
    intentVersion: INTENT_STATEMENT_VERSION,
    intentStatement: INTENT_STATEMENT,
    reviewedAtISO: '2026-11-28T19:02:10.000Z',
    scrolledToEnd: true,
    signingSessionId: '99999999-8888-7777-6666-555555555555',
    documentSha256: SOURCE_SHA,
    image: new Uint8Array(PNG_1X1),
    typedName: null,
    ...overrides,
  }
}

function model(certificates: CertificateEntry[]): SignedCopyModel {
  return {
    numberText: 'SIG-0001',
    title: 'Signed copy',
    sourceNumberText: 'EST-0007',
    sourceSha256: SOURCE_SHA,
    companyName: 'Alpha Contracting LLC',
    certificates,
  }
}

async function originalPdf(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  for (let i = 0; i < pages; i++)
    doc.addPage([612, 792]).drawText(`Issued page ${i + 1}`, { x: 72, y: 700 })
  const when = new Date('2026-11-20T12:00:00Z')
  doc.setCreationDate(when)
  doc.setModificationDate(when)
  doc.setProducer('PaperTrail')
  return doc.save({ useObjectStreams: false })
}

describe('certificate page', () => {
  it('contains every audit field the spec requires', () => {
    const rows = certificateRows(model([entry()]), entry())
    const text = rows.map((r) => `${r.label}: ${r.value}`).join('\n')

    // document number and hash
    expect(text).toContain('Document number: EST-0007')
    expect(text).toContain(`Document SHA-256: ${SOURCE_SHA}`)
    expect(text).toContain(`SHA-256 at signing: ${SOURCE_SHA}`)
    // signer name / email
    expect(text).toContain('Signer name: Pat Client')
    expect(text).toContain('Signer email: pat@example.com')
    // timestamp with timezone
    expect(text).toContain('Signed at (UTC): 2026-11-28 19:03:22 UTC')
    expect(text).toContain(
      'Signed at (signer local): 2026-11-28 14:03:22 UTC-05:00 (America/New_York)',
    )
    // IP, user agent
    expect(text).toContain('IP address: 203.0.113.7')
    expect(text).toContain('User agent: Mozilla/5.0 (iPhone;')
    // consent version (and when, and which exact text)
    expect(text).toContain(`Consent version: ${ESIGN_CONSENT_VERSION}`)
    expect(text).toContain('Consent accepted at: 2026-11-28 19:01:00 UTC')
    expect(text).toContain(`Consent text SHA-256: ${sha(ESIGN_CONSENT_TEXT)}`)
    // intent, review, method, identifiers
    expect(text).toContain(`Intent statement: "${INTENT_STATEMENT}"`)
    expect(text).toContain(`Intent version: ${INTENT_STATEMENT_VERSION}`)
    expect(text).toContain(
      'Document review: Opened and scrolled to the end at 2026-11-28 19:02:10 UTC',
    )
    expect(text).toContain('Signature method: Drawn by hand')
    expect(text).toContain('Signature ID: 11111111-2222-3333-4444-555555555555')
  })

  it('says a contractor review was opening the PDF, not scrolling it', () => {
    const rows = certificateRows(
      model([entry()]),
      entry({ signerRole: 'contractor', scrolledToEnd: false }),
    )
    expect(rows.find((r) => r.label === 'Document review')?.value).toMatch(
      /^Opened the stored PDF at /,
    )
  })
})

describe('signed copy rendering', () => {
  it('appends one certificate page per signature after the untouched original pages', async () => {
    const original = await originalPdf(2)
    const one = await renderSignedCopyPdf(original, model([entry()]))
    const two = await renderSignedCopyPdf(
      original,
      model([
        entry(),
        entry({ signerRole: 'contractor', method: 'typed', image: null, typedName: 'Sam Owner' }),
      ]),
    )
    expect(await pdfPageCount(one)).toBe(3)
    expect(await pdfPageCount(two)).toBe(4)
  })

  it('is deterministic — the same rows render to the same bytes', async () => {
    const original = await originalPdf(1)
    const a = await renderSignedCopyPdf(original, model([entry()]))
    await new Promise((r) => setTimeout(r, 1100)) // cross a clock second
    const b = await renderSignedCopyPdf(original, model([entry()]))
    expect(sha(a)).toBe(sha(b))
  })

  it('changes when the signed document changes', async () => {
    const a = await renderSignedCopyPdf(await originalPdf(1), model([entry()]))
    const b = await renderSignedCopyPdf(await originalPdf(2), model([entry()]))
    expect(sha(a)).not.toBe(sha(b))
  })

  it('refuses to render a signed copy with no signatures', async () => {
    await expect(renderSignedCopyPdf(await originalPdf(1), model([]))).rejects.toThrow()
  })
})
