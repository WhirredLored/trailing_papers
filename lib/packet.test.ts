import { describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { TINY_JPEG, pdfStrings } from '@/lib/pdf-text'
import { buildPacketModel, entryMinutes, packetText, type PacketInput } from '@/lib/packet'
import { renderPacketPdf } from '@/lib/packet-pdf'
import type { CertificateEntry } from '@/lib/signature-pdf'

function cert(over: Partial<CertificateEntry>): CertificateEntry {
  return {
    signatureId: 'sig-1',
    signerRole: 'client',
    signerName: 'Pat Client',
    signerEmail: 'pat@example.com',
    method: 'typed',
    signedAtISO: '2026-10-02T15:00:00.000Z',
    tzOffsetMinutes: -300,
    timeZone: 'America/Chicago',
    ip: '203.0.113.9',
    userAgent: 'Mozilla/5.0 (Linux; Android 14)',
    consentVersion: 'v1',
    consentAcceptedAtISO: '2026-10-02T14:59:00.000Z',
    consentSha256: 'c'.repeat(64),
    intentVersion: 'v1',
    intentStatement: 'I agree to sign electronically.',
    reviewedAtISO: '2026-10-02T14:58:00.000Z',
    scrolledToEnd: true,
    signingSessionId: 'sess-1',
    documentSha256: 'a'.repeat(64),
    image: null,
    typedName: 'Pat Client',
    ...over,
  }
}

function fixture(over: Partial<PacketInput['settings']> = {}): PacketInput {
  return {
    settings: {
      numberText: 'PKT-0001',
      scope: 'project',
      fromDate: null,
      toDate: null,
      phaseId: null,
      includeInternal: false,
      asOfISO: '2026-12-01T00:00:00.000Z',
      ...over,
    },
    letterhead: {
      companyName: 'Fixture Exteriors LLC',
      dba: null,
      addressLines: ['1 Main St', 'Cedar Rapids, IA 52401'],
      phone: '319-555-0100',
      email: null,
      website: null,
      licenseNumber: null,
      insuranceCarrier: null,
      insurancePolicy: null,
      logo: null,
    },
    project: { title: 'Smith siding', status: 'in_progress', scopeSummary: null },
    client: {
      name: 'Pat Client',
      companyName: null,
      emails: ['pat@example.com'],
      phones: [],
      notes: 'SECRET-CLIENT-NOTE',
    },
    property: {
      lines: ['9 Elm St', 'Marion, IA 52302'],
      notes: 'SECRET-PROPERTY-NOTE',
      accessNotes: 'SECRET-GATE-CODE',
    },
    estimates: [
      {
        id: 'e1',
        version: 1,
        title: 'Siding',
        status: 'superseded',
        issuedAt: '2026-09-20T12:00:00.000Z',
        expiresAt: null,
        revisedFromId: null,
        totalCents: 1_000_000,
        subtotalCents: 1_000_000,
        discountCents: 0,
        taxCents: 0,
        estimatedCostCents: 600_000,
        marginCents: 400_000,
        marginBp: 4000,
        internalNotes: 'SECRET-EST-NOTE-V1',
        documentNumberText: 'EST-0001',
        documentSha256: '1'.repeat(64),
        lines: [],
      },
      {
        id: 'e2',
        version: 2,
        title: 'Siding',
        status: 'approved',
        issuedAt: '2026-10-01T12:00:00.000Z',
        expiresAt: null,
        revisedFromId: 'e1',
        totalCents: 1_200_000,
        subtotalCents: 1_200_000,
        discountCents: 0,
        taxCents: 0,
        estimatedCostCents: 777_777,
        marginCents: 422_223,
        marginBp: 3519,
        internalNotes: 'SECRET-EST-NOTE-V2',
        documentNumberText: 'EST-0002',
        documentSha256: '2'.repeat(64),
        lines: [
          {
            description: 'Vinyl siding',
            quantity: '20',
            unit: 'square',
            unitPriceCents: 60_000,
            unitCostCents: 38_888,
            amountCents: 1_200_000,
            isOptional: false,
            isSelected: true,
          },
        ],
      },
    ],
    changeOrders: [
      {
        id: 'co1',
        numberText: 'CO-0001',
        title: 'Rotted sheathing',
        reason: 'hidden_damage',
        description: 'Replace 4 sheets',
        issuedAt: '2026-10-10T12:00:00.000Z',
        signedAt: '2026-10-10T13:00:00.000Z',
        declinedAt: null,
        voidedAt: null,
        voidReason: null,
        totalCents: 80_000,
        scheduleImpactDays: 1,
        documentNumberText: 'CO-0001',
        documentSha256: '3'.repeat(64),
        lines: [
          {
            description: 'OSB',
            quantity: '4',
            unit: 'each',
            unitPriceCents: 20_000,
            unitCostCents: 9_999,
          },
        ],
      },
      {
        id: 'co2',
        numberText: 'CO-0002',
        title: 'Gutters',
        reason: 'client_request',
        description: null,
        issuedAt: '2026-10-12T12:00:00.000Z',
        signedAt: null,
        declinedAt: '2026-10-13T12:00:00.000Z',
        voidedAt: null,
        voidReason: null,
        totalCents: 150_000,
        scheduleImpactDays: null,
        documentNumberText: 'CO-0002',
        documentSha256: null,
        lines: [],
      },
      {
        id: 'co3',
        numberText: 'CO-0003',
        title: 'Late extra',
        reason: 'other',
        description: null,
        issuedAt: '2026-12-05T12:00:00.000Z',
        signedAt: '2026-12-05T13:00:00.000Z',
        declinedAt: null,
        voidedAt: null,
        voidReason: null,
        totalCents: 99_000,
        scheduleImpactDays: null,
        documentNumberText: 'CO-0003',
        documentSha256: null,
        lines: [],
      },
    ],
    signatures: [
      {
        entry: cert({ signatureId: 's1', signedAtISO: '2026-10-02T15:00:00.000Z' }),
        sourceNumberText: 'EST-0002',
        sourceSha256: '2'.repeat(64),
      },
      {
        entry: cert({ signatureId: 's2', signedAtISO: '2026-10-10T13:00:00.000Z' }),
        sourceNumberText: 'CO-0001',
        sourceSha256: '3'.repeat(64),
      },
    ],
    invoices: [
      {
        id: 'i1',
        numberText: 'INV-0001',
        kind: 'deposit',
        title: 'Deposit',
        status: 'paid',
        issuedAt: '2026-10-03T12:00:00.000Z',
        issueDate: '2026-10-03',
        dueDate: '2026-10-10',
        totalCents: 400_000,
        amountPaidCents: 400_000,
        creditedCents: 0,
        balanceCents: 0,
        creditsNumberText: null,
        voidedAt: null,
        writtenOffAt: null,
      },
      {
        id: 'i2',
        numberText: 'INV-0002',
        kind: 'progress',
        title: 'Progress 1',
        status: 'issued',
        issuedAt: '2026-10-20T12:00:00.000Z',
        issueDate: '2026-10-20',
        dueDate: '2026-11-03',
        totalCents: 500_000,
        amountPaidCents: 0,
        creditedCents: 0,
        balanceCents: 500_000,
        creditsNumberText: null,
        voidedAt: null,
        writtenOffAt: null,
      },
    ],
    payments: [
      {
        id: 'p1',
        invoiceId: 'i1',
        invoiceNumberText: 'INV-0001',
        method: 'card',
        status: 'succeeded',
        amountCents: 400_000,
        feeCents: 11_630,
        netCents: 388_370,
        paidAt: '2026-10-04T12:00:00.000Z',
        reference: null,
        refunds: [],
      },
    ],
    phases: [
      {
        id: 'ph1',
        name: 'Demo',
        status: 'complete',
        sortOrder: 1,
        estimatedHours: 8,
        notes: 'SECRET-PHASE-NOTE',
        completedAt: '2026-10-15T20:00:00.000Z',
      },
      {
        id: 'ph2',
        name: 'Siding',
        status: 'in_progress',
        sortOrder: 2,
        estimatedHours: 40,
        notes: null,
        completedAt: null,
      },
    ],
    timeEntries: [
      {
        id: 't1',
        phaseId: 'ph1',
        userName: 'Owner',
        startedAt: '2026-10-14T13:00:00.000Z',
        endedAt: '2026-10-14T19:00:00.000Z',
        note: 'SECRET-TIME-NOTE',
      },
      {
        id: 't2',
        phaseId: 'ph1',
        userName: 'Owner',
        startedAt: '2026-10-15T13:00:00.000Z',
        endedAt: '2026-10-15T17:30:00.000Z',
        note: null,
      },
      {
        id: 't3',
        phaseId: 'ph2',
        userName: 'Owner',
        startedAt: '2026-11-02T13:00:00.000Z',
        endedAt: '2026-11-02T23:00:00.000Z',
        note: null,
      },
    ],
    photos: [
      {
        id: 'f1',
        phaseId: 'ph1',
        sessionId: 'ss1',
        sessionKind: 'before',
        sessionNotes: 'SECRET-SESSION-NOTE',
        capturedAt: '2026-10-14T13:05:00.000Z',
        caption: 'North wall',
        checklistLabel: null,
        internalOnly: false,
        sha256: 'f'.repeat(64),
        lat: 41.97,
        lon: -91.66,
        thumbnail: TINY_JPEG,
      },
      {
        id: 'f2',
        phaseId: 'ph1',
        sessionId: 'ss1',
        sessionKind: 'issue',
        sessionNotes: 'SECRET-SESSION-NOTE',
        capturedAt: '2026-10-14T13:06:00.000Z',
        caption: 'SECRET-INTERNAL-PHOTO',
        checklistLabel: null,
        internalOnly: true,
        sha256: 'e'.repeat(64),
        lat: null,
        lon: null,
        thumbnail: null,
      },
      {
        id: 'f3',
        phaseId: 'ph2',
        sessionId: 'ss2',
        sessionKind: 'progress',
        sessionNotes: null,
        capturedAt: '2026-11-02T15:00:00.000Z',
        caption: 'Starter strip',
        checklistLabel: 'Starter level',
        internalOnly: false,
        sha256: 'd'.repeat(64),
        lat: null,
        lon: null,
        thumbnail: null,
      },
    ],
    access: [
      {
        documentNumberText: 'EST-0002',
        kind: 'link_created',
        at: '2026-10-01T12:01:00.000Z',
        ip: null,
        userAgent: null,
        who: null,
      },
      {
        documentNumberText: 'EST-0002',
        kind: 'viewed',
        at: '2026-10-01T18:00:00.000Z',
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0',
        who: null,
      },
      {
        documentNumberText: 'EST-0002',
        kind: 'viewed',
        at: '2026-10-02T14:57:00.000Z',
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0',
        who: null,
      },
      {
        documentNumberText: 'EST-0002',
        kind: 'signed',
        at: '2026-10-02T15:00:00.000Z',
        ip: '203.0.113.9',
        userAgent: 'Mozilla/5.0',
        who: 'Pat Client',
      },
    ],
  }
}

const SECRETS = [
  'SECRET-CLIENT-NOTE',
  'SECRET-PROPERTY-NOTE',
  'SECRET-GATE-CODE',
  'SECRET-EST-NOTE-V1',
  'SECRET-EST-NOTE-V2',
  'SECRET-PHASE-NOTE',
  'SECRET-TIME-NOTE',
  'SECRET-SESSION-NOTE',
  'SECRET-INTERNAL-PHOTO',
  '$7,777.77', // estimated cost
  '$388.88', // a line's unit cost
  '$116.30', // a card fee
  '41.97000', // GPS
]

describe('buildPacketModel', () => {
  it('has every section, in the order the spec lists', () => {
    const m = buildPacketModel(fixture())
    expect(m.sections.map((s) => s.key)).toEqual([
      'contract',
      'signatures',
      'payments',
      'phases',
      'photos',
      'access',
    ])
  })

  it('derives the contract total from the signed version plus approved change orders only', () => {
    const t = packetText(buildPacketModel(fixture()))
    // v2 $12,000 + CO-0001 $800; CO-0002 declined; CO-0003 is after the cut-off.
    expect(t).toContain('Current contract total\n$12,800.00')
    expect(t).toContain('SUPERSEDED - version 1 was replaced by version 2')
    expect(t).not.toContain('CO-0003')
  })

  it('reports the balance, payments and hours from the rows', () => {
    const m = buildPacketModel(fixture())
    const t = packetText(m)
    expect(m.sections.find((s) => s.key === 'payments')!.summary).toBe(
      '2 invoices, 1 payment, balance $5,000.00',
    )
    expect(t).toContain('Received, less refunds')
    // Demo: 6h + 4.5h = 10.5h against 8h.
    expect(t).toContain('Demo\nComplete\n8.00 h\n10.50 h\n+2.50 h')
    expect(m.sections.find((s) => s.key === 'phases')!.summary).toBe('2 phases, 20.50 h logged')
  })

  it('client copy leaves out every internal field; internal record includes them', () => {
    const client = packetText(buildPacketModel(fixture()))
    const internal = packetText(buildPacketModel(fixture({ includeInternal: true })))
    for (const s of SECRETS) {
      expect(client, s).not.toContain(s)
      expect(internal, s).toContain(s)
    }
    expect(client).toContain('CLIENT COPY.')
    expect(internal).toContain('INTERNAL RECORD.')
    // The only photos that differ are internal-only ones.
    expect(buildPacketModel(fixture()).sections.find((s) => s.key === 'photos')!.summary).toBe(
      '2 photos',
    )
    expect(
      buildPacketModel(fixture({ includeInternal: true })).sections.find((s) => s.key === 'photos')!
        .summary,
    ).toBe('3 photos')
  })

  it('a date range limits hours, photos and access but not the contract or ledger', () => {
    const m = buildPacketModel(
      fixture({ scope: 'dates', fromDate: '2026-11-01', toDate: '2026-11-30' }),
    )
    const t = packetText(m)
    expect(m.sections.find((s) => s.key === 'phases')!.summary).toBe('2 phases, 10.00 h logged')
    expect(m.sections.find((s) => s.key === 'photos')!.summary).toBe('1 photo')
    expect(t).toContain('$12,800.00')
    expect(t).toContain('INV-0001')
    expect(m.cover.scopeStatement).toContain('November 1, 2026 to November 30, 2026')
  })

  it('a phase scope limits hours and photos to that phase', () => {
    const m = buildPacketModel(fixture({ scope: 'phase', phaseId: 'ph2' }))
    expect(m.sections.find((s) => s.key === 'phases')!.summary).toBe('1 phase, 10.00 h logged')
    expect(m.sections.find((s) => s.key === 'photos')!.summary).toBe('1 photo')
    expect(m.cover.scopeStatement).toContain('"Siding"')
  })

  it('an earlier as-of hides everything after it', () => {
    const m = buildPacketModel(fixture({ asOfISO: '2026-10-02T00:00:00.000Z' }))
    const t = packetText(m)
    expect(t).toContain('Sent, not signed')
    expect(t).not.toContain('CO-0001')
    expect(m.sections.find((s) => s.key === 'signatures')!.summary).toBe('0 signatures')
    expect(t).toContain('Current contract total\n$0.00')
  })

  it('counts a clock still running at the cut-off up to the cut-off', () => {
    expect(
      entryMinutes(
        {
          id: 'x',
          phaseId: 'p',
          userName: 'u',
          startedAt: '2026-12-01T10:00:00.000Z',
          endedAt: null,
          note: null,
        },
        '2026-12-01T11:30:00.000Z',
      ),
    ).toBe(90)
  })
})

describe('renderPacketPdf', () => {
  it('is byte-identical across regeneration', async () => {
    const a = await renderPacketPdf(buildPacketModel(fixture()))
    const b = await renderPacketPdf(buildPacketModel(fixture()))
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('prints the redaction decision into the PDF itself', async () => {
    const client = await pdfStrings(await renderPacketPdf(buildPacketModel(fixture())))
    const internal = await pdfStrings(
      await renderPacketPdf(buildPacketModel(fixture({ includeInternal: true }))),
    )
    expect(client).toContain('CLIENT COPY')
    expect(internal).toContain('INTERNAL RECORD')
    for (const s of SECRETS) {
      expect(client, s).not.toContain(s)
      expect(internal.replace(/\n/g, ' '), s).toContain(s)
    }
    for (const title of [
      'Contract history',
      'Signature certificates',
      'Payment ledger',
      'Phase record',
      'Photo record',
      'Access log',
    ])
      expect(client).toContain(title)
    expect(client).toMatch(/PKT-0001 - Client copy - page 1 of \d+/)
  })

  it('embeds the photo thumbnail it was given', async () => {
    const bytes = await renderPacketPdf(buildPacketModel(fixture()))
    expect(Buffer.from(bytes).toString('latin1')).toMatch(/\/Subtype \/Image/)
  })

  it('the cover manifest points at the page each section starts on', async () => {
    const bytes = await renderPacketPdf(buildPacketModel(fixture()))
    const text = await pdfStrings(bytes)
    const doc = await PDFDocument.load(bytes)
    const pages = doc.getPageCount()
    const m = text.match(/page (\d+)\n/g)
    expect(m).not.toBeNull()
    expect(pages).toBeGreaterThanOrEqual(7)
    expect(text).toContain('1. Contract history\npage 2')
  })
})

describe('buildZip', () => {
  it('computes the standard CRC-32', async () => {
    const { crc32 } = await import('@/lib/zip')
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })

  it('is deterministic and lists every entry', async () => {
    const { buildZip } = await import('@/lib/zip')
    const entries = [
      { name: 'a.pdf', bytes: new Uint8Array([1, 2, 3]) },
      { name: 'photos/001.jpg', bytes: TINY_JPEG },
    ]
    const a = buildZip(entries, new Date('2026-12-01T00:00:00Z'))
    const b = buildZip(entries, new Date('2026-12-01T00:00:00Z'))
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    const view = new DataView(a.buffer, a.byteOffset, a.byteLength)
    expect(view.getUint32(a.length - 22, true)).toBe(0x06054b50)
    expect(view.getUint16(a.length - 22 + 10, true)).toBe(2)
  })
})
