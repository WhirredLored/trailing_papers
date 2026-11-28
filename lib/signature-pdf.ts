import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { formatSigningInstant } from '@/lib/dates'
import { sanitizeForPdf, wrapText } from '@/lib/pdf'

/**
 * Signed-copy rendering (C11): the issued document plus one certificate page per
 * signature.
 *
 * The issued pages are NOT re-rendered. The stored, hash-verified bytes of the
 * original are loaded and certificate pages are appended to them, so pages 1..N
 * of a signed copy are the very pages the signer reviewed — not a fresh render
 * that merely ought to match. The certificate prints the original's sha256, which
 * is what ties the signature to that exact record (ESIGN/UETA "association").
 *
 * Deterministic for the same reasons as lib/pdf.ts: no clock, no Intl, metadata
 * pinned to the frozen signing instant. A signed copy can therefore be
 * regenerated from its rows and must hash the same; lib/esign.test.ts checks it.
 */

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 54
const CONTENT_LEFT = MARGIN
const CONTENT_RIGHT = PAGE_WIDTH - MARGIN
const CONTENT_WIDTH = CONTENT_RIGHT - CONTENT_LEFT
const LABEL_WIDTH = 150
const VALUE_LEFT = CONTENT_LEFT + LABEL_WIDTH
const VALUE_WIDTH = CONTENT_RIGHT - VALUE_LEFT

const SIZE_TITLE = 15
const SIZE_HEADING = 10
const SIZE_BODY = 9
const SIZE_SMALL = 7.5
const LEADING = 12

const INK = rgb(0.1, 0.1, 0.1)
const INK_SOFT = rgb(0.38, 0.38, 0.38)
const RULE = rgb(0.72, 0.72, 0.72)
const RULE_STRONG = rgb(0.25, 0.25, 0.25)

export type CertificateSignerRole = 'client' | 'contractor'

export interface CertificateEntry {
  signatureId: string
  signerRole: CertificateSignerRole
  signerName: string
  signerEmail: string
  method: 'drawn' | 'typed'
  signedAtISO: string
  /** Minutes east of UTC, as reported by the signer's browser; null if unknown. */
  tzOffsetMinutes: number | null
  timeZone: string | null
  ip: string | null
  userAgent: string | null
  consentVersion: string
  consentAcceptedAtISO: string
  consentSha256: string | null
  intentVersion: string
  intentStatement: string
  reviewedAtISO: string | null
  scrolledToEnd: boolean | null
  signingSessionId: string | null
  /** sha256 recorded on the signature row — the hash at the moment of signing. */
  documentSha256: string
  /** PNG bytes for a drawn signature. */
  image: Uint8Array | null
  typedName: string | null
}

export interface SignedCopyModel {
  /** This signed copy's own number, e.g. "SIG-0001". */
  numberText: string
  /** "Signed copy" or "Fully executed copy". */
  title: string
  sourceNumberText: string
  sourceSha256: string
  companyName: string
  certificates: CertificateEntry[]
}

export interface CertificateRow {
  label: string
  value: string
  mono?: boolean
}

function roleLabel(role: CertificateSignerRole): string {
  return role === 'client' ? 'Client' : 'Contractor (countersignature)'
}

/**
 * Every field the certificate prints, in order. Pure, so the acceptance case
 * "certificate page contains every audit field" is tested against this list,
 * and the renderer draws exactly this list — there is no second source.
 */
export function certificateRows(
  model: Pick<SignedCopyModel, 'sourceNumberText' | 'sourceSha256'>,
  entry: CertificateEntry,
): CertificateRow[] {
  const when = formatSigningInstant(entry.signedAtISO, entry.tzOffsetMinutes, entry.timeZone)
  const consentAt = formatSigningInstant(entry.consentAcceptedAtISO, null, null)
  const reviewedAt = entry.reviewedAtISO
    ? formatSigningInstant(entry.reviewedAtISO, null, null).utc
    : null

  const rows: CertificateRow[] = [
    { label: 'Document number', value: model.sourceNumberText },
    { label: 'Document SHA-256', value: model.sourceSha256, mono: true },
    { label: 'SHA-256 at signing', value: entry.documentSha256, mono: true },
    { label: 'Signer role', value: roleLabel(entry.signerRole) },
    { label: 'Signer name', value: entry.signerName },
    { label: 'Signer email', value: entry.signerEmail },
    { label: 'Signed at (UTC)', value: when.utc },
    { label: 'Signed at (signer local)', value: when.local ?? 'Not reported by signer device' },
    { label: 'IP address', value: entry.ip ?? 'Not recorded' },
    { label: 'User agent', value: entry.userAgent ?? 'Not recorded' },
    { label: 'Consent version', value: entry.consentVersion },
    { label: 'Consent accepted at', value: consentAt.utc },
  ]
  if (entry.consentSha256) {
    rows.push({ label: 'Consent text SHA-256', value: entry.consentSha256, mono: true })
  }
  rows.push(
    { label: 'Intent statement', value: `"${entry.intentStatement}"` },
    { label: 'Intent version', value: entry.intentVersion },
    {
      label: 'Document review',
      value:
        reviewedAt === null
          ? 'Not recorded'
          : entry.scrolledToEnd
            ? `Opened and scrolled to the end at ${reviewedAt}`
            : `Opened the stored PDF at ${reviewedAt}`,
    },
    { label: 'Signature method', value: entry.method === 'drawn' ? 'Drawn by hand' : 'Typed name' },
    { label: 'Signature ID', value: entry.signatureId, mono: true },
  )
  if (entry.signingSessionId) {
    rows.push({ label: 'Signing session', value: entry.signingSessionId, mono: true })
  }
  return rows
}

interface Fonts {
  regular: PDFFont
  bold: PDFFont
  oblique: PDFFont
  mono: PDFFont
}

function text(
  page: PDFPage,
  value: string,
  x: number,
  y: number,
  size: number,
  font: PDFFont,
  color = INK,
) {
  page.drawText(sanitizeForPdf(value), { x, y, size, font, color })
}

/** Break a string with no spaces (a hash, a UUID) at the column width. */
function wrapHard(value: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const out: string[] = []
  let current = ''
  for (const ch of value) {
    if (font.widthOfTextAtSize(current + ch, size) > maxWidth && current) {
      out.push(current)
      current = ch
    } else {
      current += ch
    }
  }
  if (current) out.push(current)
  return out
}

async function drawCertificatePage(
  doc: PDFDocument,
  fonts: Fonts,
  model: SignedCopyModel,
  entry: CertificateEntry,
  index: number,
): Promise<void> {
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT])
  let y = PAGE_HEIGHT - MARGIN

  text(page, 'CERTIFICATE OF ELECTRONIC SIGNATURE', CONTENT_LEFT, y, SIZE_TITLE, fonts.bold)
  y -= LEADING + 6
  text(
    page,
    `${model.title} ${model.numberText}  ·  certificate ${index + 1} of ${model.certificates.length}  ·  ${model.companyName}`,
    CONTENT_LEFT,
    y,
    SIZE_SMALL,
    fonts.regular,
    INK_SOFT,
  )
  y -= 10
  page.drawLine({
    start: { x: CONTENT_LEFT, y },
    end: { x: CONTENT_RIGHT, y },
    thickness: 1,
    color: RULE_STRONG,
  })
  y -= LEADING + 4

  for (const row of certificateRows(model, entry)) {
    const font = row.mono ? fonts.mono : fonts.regular
    const size = row.mono ? SIZE_SMALL + 0.5 : SIZE_BODY
    const lines = row.mono
      ? wrapHard(sanitizeForPdf(row.value), font, size, VALUE_WIDTH)
      : wrapText(row.value, font, size, VALUE_WIDTH)
    text(page, row.label, CONTENT_LEFT, y, SIZE_BODY, fonts.bold, INK_SOFT)
    for (const line of lines) {
      text(page, line, VALUE_LEFT, y, size, font)
      y -= LEADING
    }
    y -= 3
  }

  y -= 8
  text(page, 'SIGNATURE', CONTENT_LEFT, y, SIZE_HEADING, fonts.bold, INK_SOFT)
  y -= 8

  const boxHeight = 84
  const boxWidth = 300
  const boxBottom = y - boxHeight
  page.drawRectangle({
    x: CONTENT_LEFT,
    y: boxBottom,
    width: boxWidth,
    height: boxHeight,
    borderColor: RULE,
    borderWidth: 0.75,
  })

  if (entry.method === 'drawn' && entry.image) {
    const png = await doc.embedPng(entry.image)
    const scale = Math.min((boxWidth - 16) / png.width, (boxHeight - 16) / png.height, 1)
    const w = png.width * scale
    const h = png.height * scale
    page.drawImage(png, {
      x: CONTENT_LEFT + (boxWidth - w) / 2,
      y: boxBottom + (boxHeight - h) / 2,
      width: w,
      height: h,
    })
  } else if (entry.typedName) {
    const typed = sanitizeForPdf(entry.typedName)
    const size = Math.min(
      24,
      ((boxWidth - 24) / Math.max(1, fonts.oblique.widthOfTextAtSize(typed, 24))) * 24,
    )
    page.drawText(typed, {
      x: CONTENT_LEFT + 12,
      y: boxBottom + boxHeight / 2 - size / 3,
      size,
      font: fonts.oblique,
      color: INK,
    })
  }
  y = boxBottom - LEADING
  text(
    page,
    `${entry.signerName}  ·  ${roleLabel(entry.signerRole)}`,
    CONTENT_LEFT,
    y,
    SIZE_BODY,
    fonts.regular,
  )

  // Footer explanation — mechanics, not legal language.
  const note = wrapText(
    `The pages before this certificate are document ${model.sourceNumberText} exactly as it was issued and ` +
      `reviewed by the signer. Its SHA-256 is printed above; recomputing it over the original issued file must ` +
      `give the same value. A different value means the document is not the one that was signed.`,
    fonts.regular,
    SIZE_SMALL,
    CONTENT_WIDTH,
  )
  let fy = MARGIN + 10 + note.length * (LEADING - 2)
  page.drawLine({
    start: { x: CONTENT_LEFT, y: fy + 6 },
    end: { x: CONTENT_RIGHT, y: fy + 6 },
    thickness: 0.5,
    color: RULE,
  })
  for (const line of note) {
    fy -= LEADING - 2
    text(page, line, CONTENT_LEFT, fy, SIZE_SMALL, fonts.regular, INK_SOFT)
  }
}

/**
 * Append certificate pages to the original issued PDF.
 *
 * Pure with respect to its inputs: same original bytes and model in, same bytes out.
 */
export async function renderSignedCopyPdf(
  originalBytes: Uint8Array,
  model: SignedCopyModel,
): Promise<Uint8Array> {
  if (model.certificates.length === 0) {
    throw new Error('A signed copy needs at least one signature.')
  }

  // updateMetadata: false — pdf-lib otherwise stamps ModDate with the current
  // clock on load, which would make every regeneration hash differently.
  const doc = await PDFDocument.load(originalBytes, { updateMetadata: false })
  const fonts: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    oblique: await doc.embedFont(StandardFonts.HelveticaOblique),
    mono: await doc.embedFont(StandardFonts.Courier),
  }

  for (const [index, entry] of model.certificates.entries()) {
    await drawCertificatePage(doc, fonts, model, entry, index)
  }

  const lastSigned = model.certificates
    .map((c) => c.signedAtISO)
    .sort()
    .at(-1) as string
  const signedAt = new Date(lastSigned)

  doc.setTitle(`${model.numberText} ${model.title} of ${model.sourceNumberText}`)
  doc.setSubject(`${model.title} of ${model.sourceNumberText}`)
  doc.setAuthor(sanitizeForPdf(model.companyName))
  doc.setProducer('PaperTrail')
  doc.setCreator('PaperTrail')
  doc.setModificationDate(signedAt)

  return doc.save({ useObjectStreams: false })
}

/** Page count of a PDF — used by tests and by the signed-copy sanity check. */
export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false })
  return doc.getPageCount()
}
