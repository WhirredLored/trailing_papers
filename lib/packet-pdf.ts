import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import { sanitizeForPdf, wrapText } from '@/lib/pdf'
import type { KvRow, PacketBlock, PacketModel } from '@/lib/packet'

/**
 * C19 — draws a PacketModel. Deterministic: same model in, same bytes out.
 * Standard-14 fonts only, metadata dated from the packet's frozen `as_of`,
 * no object streams (the same rules as lib/pdf.ts).
 *
 * Body sections are drawn first so their page numbers are known; the cover,
 * whose manifest lists those page numbers, is then inserted as page 1.
 */

const W = 612
const H = 792
const M = 54
const CW = W - 2 * M
const FOOT = 40
const INK = rgb(0.1, 0.1, 0.1)
const SOFT = rgb(0.4, 0.4, 0.4)
const RULE = rgb(0.8, 0.8, 0.8)
const WARN = rgb(0.55, 0.3, 0)

interface Fonts {
  regular: PDFFont
  bold: PDFFont
  oblique: PDFFont
  mono: PDFFont
}

interface Ctx {
  doc: PDFDocument
  f: Fonts
  page: PDFPage
  y: number
  section: string
}

function newPage(c: Ctx) {
  c.page = c.doc.addPage([W, H])
  c.y = H - M
  c.page.drawText(sanitizeForPdf(c.section), {
    x: M,
    y: H - 34,
    size: 8,
    font: c.f.bold,
    color: SOFT,
  })
}

function ensure(c: Ctx, height: number) {
  if (c.y - height < M + FOOT - 14) newPage(c)
}

function text(
  c: Ctx,
  s: string,
  opts: {
    font?: PDFFont
    size?: number
    color?: ReturnType<typeof rgb>
    x?: number
    width?: number
    gap?: number
  } = {},
) {
  const font = opts.font ?? c.f.regular
  const size = opts.size ?? 9.5
  const lines = wrapText(s, font, size, opts.width ?? CW)
  for (const line of lines) {
    ensure(c, size + 3)
    c.page.drawText(line, { x: opts.x ?? M, y: c.y - size, size, font, color: opts.color ?? INK })
    c.y -= size + 3
  }
  c.y -= opts.gap ?? 4
}

function kv(c: Ctx, rows: KvRow[]) {
  const lw = 150
  for (const r of rows) {
    const font = r.mono ? c.f.mono : c.f.regular
    const size = r.mono ? 8 : 9
    const vl = wrapText(r.value || '-', font, size, CW - lw)
    const ll = wrapText(r.label, c.f.bold, 8.5, lw - 8)
    const h = Math.max(vl.length, ll.length) * (size + 3) + 3
    ensure(c, h)
    ll.forEach((l, i) =>
      c.page.drawText(l, {
        x: M,
        y: c.y - 9 - i * (size + 3),
        size: 8.5,
        font: c.f.bold,
        color: SOFT,
      }),
    )
    vl.forEach((l, i) =>
      c.page.drawText(l, { x: M + lw, y: c.y - 9 - i * (size + 3), size, font, color: INK }),
    )
    c.y -= h
  }
  c.y -= 6
}

function table(c: Ctx, b: Extract<PacketBlock, { t: 'table' }>) {
  const size = 8.5
  const xs: number[] = []
  let acc = M
  for (const col of b.columns) {
    xs.push(acc)
    acc += col.width * CW
  }
  const drawRow = (cells: string[], font: PDFFont, rule: boolean) => {
    const wrapped = b.columns.map((col, i) =>
      wrapText(cells[i] ?? '', font, size, col.width * CW - 6),
    )
    const h = Math.max(...wrapped.map((w) => w.length)) * (size + 3) + 4
    ensure(c, h)
    wrapped.forEach((lines, i) => {
      const col = b.columns[i]!
      const x0 = xs[i]!
      lines.forEach((l, j) => {
        const x =
          col.align === 'right' ? x0 + col.width * CW - 6 - font.widthOfTextAtSize(l, size) : x0
        c.page.drawText(l, { x, y: c.y - size - j * (size + 3), size, font, color: INK })
      })
    })
    c.y -= h
    if (rule)
      c.page.drawLine({
        start: { x: M, y: c.y + 1 },
        end: { x: M + CW, y: c.y + 1 },
        thickness: 0.5,
        color: RULE,
      })
  }
  drawRow(
    b.columns.map((col) => col.label),
    c.f.bold,
    true,
  )
  for (const r of b.rows) drawRow(r, c.f.regular, false)
  if (b.totalRow) {
    c.page.drawLine({
      start: { x: M, y: c.y + 1 },
      end: { x: M + CW, y: c.y + 1 },
      thickness: 0.8,
      color: INK,
    })
    c.y -= 2
    drawRow(b.totalRow, c.f.bold, false)
  }
  c.y -= 8
}

async function embed(doc: PDFDocument, input: Uint8Array): Promise<PDFImage | null> {
  // pdf-lib misreads a view that does not start at offset 0 of its buffer (a
  // pooled Node Buffer, a subarray) and reports "SOI not found"; copy first.
  const bytes = new Uint8Array(input)
  try {
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return await doc.embedPng(bytes)
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return await doc.embedJpg(bytes)
  } catch {
    return null
  }
  return null
}

async function block(c: Ctx, b: PacketBlock) {
  switch (b.t) {
    case 'heading':
      ensure(c, 40)
      c.y -= 6
      text(c, b.text, { font: c.f.bold, size: 11.5, gap: 2 })
      return
    case 'para':
      text(c, b.text, { font: b.soft ? c.f.oblique : c.f.regular, color: b.soft ? SOFT : INK })
      return
    case 'marker':
      ensure(c, 22)
      c.page.drawRectangle({ x: M, y: c.y - 16, width: CW, height: 16, color: rgb(1, 0.95, 0.85) })
      c.page.drawText(sanitizeForPdf(b.text).slice(0, 110), {
        x: M + 6,
        y: c.y - 11.5,
        size: 8.5,
        font: c.f.bold,
        color: WARN,
      })
      c.y -= 22
      return
    case 'kv':
      kv(c, b.rows)
      return
    case 'table':
      table(c, b)
      return
    case 'pageBreak':
      newPage(c)
      return
    case 'signature': {
      ensure(c, 100)
      c.page.drawRectangle({
        x: M,
        y: c.y - 80,
        width: 260,
        height: 80,
        borderColor: RULE,
        borderWidth: 0.8,
      })
      const img = b.image ? await embed(c.doc, b.image) : null
      if (img) {
        const s = Math.min(250 / img.width, 70 / img.height)
        c.page.drawImage(img, {
          x: M + 5,
          y: c.y - 75,
          width: img.width * s,
          height: img.height * s,
        })
      } else if (b.typedName) {
        c.page.drawText(sanitizeForPdf(b.typedName), {
          x: M + 12,
          y: c.y - 48,
          size: 20,
          font: c.f.oblique,
          color: INK,
        })
      }
      c.y -= 86
      text(c, b.caption, { size: 8.5, color: SOFT })
      return
    }
    case 'photo': {
      const box = 150
      const lineH = 11
      const textW = CW - box - 14
      const wrapped = b.lines.flatMap((l, i) =>
        wrapText(
          l,
          i === 0 ? c.f.bold : l.startsWith('SHA-256') ? c.f.mono : c.f.regular,
          l.startsWith('SHA-256') ? 7 : 8.5,
          textW,
        ).map((w) => ({ w, i, sha: l.startsWith('SHA-256') })),
      )
      const h = Math.max(box * 0.75, wrapped.length * lineH) + 10
      ensure(c, h)
      const img = b.image ? await embed(c.doc, b.image) : null
      if (img) {
        const s = Math.min(box / img.width, (box * 0.75) / img.height)
        c.page.drawImage(img, {
          x: M,
          y: c.y - img.height * s,
          width: img.width * s,
          height: img.height * s,
        })
      } else {
        c.page.drawRectangle({
          x: M,
          y: c.y - box * 0.75,
          width: box,
          height: box * 0.75,
          borderColor: RULE,
          borderWidth: 0.8,
        })
        c.page.drawText('Image not embedded', {
          x: M + 30,
          y: c.y - box * 0.4,
          size: 8,
          font: c.f.oblique,
          color: SOFT,
        })
      }
      wrapped.forEach((r, j) =>
        c.page.drawText(r.w, {
          x: M + box + 14,
          y: c.y - 9 - j * lineH,
          size: r.sha ? 7 : 8.5,
          font: r.i === 0 ? c.f.bold : r.sha ? c.f.mono : c.f.regular,
          color: r.sha ? SOFT : INK,
        }),
      )
      c.y -= h
      c.page.drawLine({
        start: { x: M, y: c.y + 4 },
        end: { x: M + CW, y: c.y + 4 },
        thickness: 0.4,
        color: RULE,
      })
      return
    }
  }
}

function drawLetterheadLines(c: Ctx, model: PacketModel) {
  const lh = model.letterhead
  text(c, lh.companyName, { font: c.f.bold, size: 14, gap: 1 })
  const lines = [
    lh.dba && lh.dba !== lh.companyName ? `d/b/a ${lh.dba}` : null,
    ...lh.addressLines,
    [lh.phone, lh.email, lh.website].filter(Boolean).join(' - ') || null,
  ]
  if (lh.licenseNumber) lines.push(`Licence ${lh.licenseNumber}`)
  if (lh.insuranceCarrier)
    lines.push(
      `Insured by ${lh.insuranceCarrier}${lh.insurancePolicy ? `, policy ${lh.insurancePolicy}` : ''}`,
    )
  for (const l of lines) if (l) text(c, l, { size: 9, color: SOFT, gap: 0 })
  c.y -= 10
}

export async function renderPacketPdf(model: PacketModel): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const f: Fonts = {
    regular: await doc.embedFont(StandardFonts.Helvetica),
    bold: await doc.embedFont(StandardFonts.HelveticaBold),
    oblique: await doc.embedFont(StandardFonts.HelveticaOblique),
    mono: await doc.embedFont(StandardFonts.Courier),
  }
  const c: Ctx = { doc, f, page: undefined as unknown as PDFPage, y: 0, section: '' }

  // Body: each section starts on a new page; record where.
  const starts: number[] = []
  for (const [i, sec] of model.sections.entries()) {
    c.section = `${model.numberText} - ${i + 1}. ${sec.title}`
    newPage(c)
    starts.push(doc.getPageCount())
    text(c, `${i + 1}. ${sec.title}`, { font: f.bold, size: 16, gap: 2 })
    text(c, sec.summary, { size: 9, color: SOFT, gap: 8 })
    for (const b of sec.blocks) await block(c, b)
  }

  // Cover, inserted first. It must fit on one page; long values wrap within it.
  const cover = doc.insertPage(0, [W, H])
  c.page = cover
  c.y = H - M
  c.section = ''
  if (model.letterhead.logo) {
    const img = await embed(doc, model.letterhead.logo.bytes)
    if (img) {
      const s = Math.min(140 / img.width, 50 / img.height)
      cover.drawImage(img, {
        x: W - M - img.width * s,
        y: H - M - img.height * s,
        width: img.width * s,
        height: img.height * s,
      })
    }
  }
  drawLetterheadLines(c, model)
  text(c, 'Project evidence packet', { font: f.bold, size: 22, gap: 6 })
  kv(c, model.cover.rows)
  ensure(c, 60)
  const mode = model.includeInternal ? 'INTERNAL RECORD' : 'CLIENT COPY'
  c.page.drawRectangle({
    x: M,
    y: c.y - 20,
    width: CW,
    height: 20,
    color: model.includeInternal ? rgb(1, 0.92, 0.85) : rgb(0.9, 0.95, 1),
  })
  c.page.drawText(mode, { x: M + 8, y: c.y - 14, size: 10, font: f.bold, color: INK })
  c.y -= 26
  text(c, model.cover.modeStatement, { size: 9 })
  text(c, model.cover.scopeStatement, { size: 9, gap: 10 })
  text(c, 'Contents', { font: f.bold, size: 12, gap: 2 })
  model.sections.forEach((sec, i) => {
    const pageNo = (starts[i] ?? 0) + 1
    ensure(c, 14)
    const label = `${i + 1}. ${sec.title}`
    c.page.drawText(sanitizeForPdf(label), {
      x: M,
      y: c.y - 10,
      size: 10,
      font: f.bold,
      color: INK,
    })
    const pg = `page ${pageNo}`
    c.page.drawText(pg, {
      x: M + CW - f.regular.widthOfTextAtSize(pg, 10),
      y: c.y - 10,
      size: 10,
      font: f.regular,
      color: INK,
    })
    c.y -= 14
    text(c, sec.summary, { size: 8.5, color: SOFT, x: M + 14, width: CW - 80, gap: 3 })
  })
  c.y -= 8
  text(
    c,
    `Times are UTC. Every document listed carries the SHA-256 of its stored file; the certificates record the hash at the moment of signing. This packet's own SHA-256 is recorded with ${model.numberText} and can be checked by regenerating it.`,
    { size: 8, color: SOFT },
  )

  // Footers on every page.
  const total = doc.getPageCount()
  doc.getPages().forEach((p, i) => {
    const s = `${model.numberText} - ${model.includeInternal ? 'Internal record' : 'Client copy'} - page ${i + 1} of ${total}`
    p.drawText(s, { x: M, y: 26, size: 7.5, font: f.regular, color: SOFT })
  })

  const asOf = new Date(model.asOfISO)
  doc.setTitle(sanitizeForPdf(`${model.numberText} ${model.title}`))
  doc.setSubject('Project evidence packet')
  doc.setAuthor(sanitizeForPdf(model.letterhead.companyName))
  doc.setProducer('PaperTrail')
  doc.setCreator('PaperTrail')
  doc.setCreationDate(asOf)
  doc.setModificationDate(asOf)
  return doc.save({ useObjectStreams: false })
}
