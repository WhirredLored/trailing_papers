import type { ClientDocumentPayload } from '@/lib/share-server'
import { formatCents } from '@/lib/money'
import { formatDateStable } from '@/lib/dates'

/**
 * The client-facing rendering of an issued document (C10), shared by the
 * zero-JS viewer (pages/v/[token].tsx) and the signing page
 * (pages/v/[token]/sign.tsx) so a client reviews exactly what they viewed —
 * one renderer of the payload, not two that could drift (the same lesson as
 * C10's unitLabel() and formatDateStable() fixes).
 */
export default function ClientDocumentBody({ document }: { document: ClientDocumentPayload }) {
  return (
    <>
      {/* Letterhead & Metadata */}
      <section className="share-header-grid">
        <div className="share-company-info">
          <h1 className="share-company-name">{document.letterhead.companyName}</h1>
          {document.letterhead.dba && <p className="share-dba">dba {document.letterhead.dba}</p>}
          <div className="share-address-block">
            {document.letterhead.addressLines.map((line, idx) => (
              <div key={idx}>{line}</div>
            ))}
          </div>
          {(document.letterhead.phone || document.letterhead.email) && (
            <div className="share-company-contact">
              {document.letterhead.phone && (
                <div>
                  Tel:{' '}
                  <a href={`tel:${document.letterhead.phone.replace(/[^0-9+]/g, '')}`}>
                    {document.letterhead.phone}
                  </a>
                </div>
              )}
              {document.letterhead.email && (
                <div>
                  Email:{' '}
                  <a href={`mailto:${document.letterhead.email}`}>{document.letterhead.email}</a>
                </div>
              )}
            </div>
          )}
          {(document.letterhead.licenseNumber || document.letterhead.insuranceCarrier) && (
            <div className="share-credentials">
              {document.letterhead.licenseNumber && (
                <div>Lic: {document.letterhead.licenseNumber}</div>
              )}
              {document.letterhead.insuranceCarrier && (
                <div>
                  Insured: {document.letterhead.insuranceCarrier}
                  {document.letterhead.insurancePolicy
                    ? ` (${document.letterhead.insurancePolicy})`
                    : ''}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="share-meta-box">
          <div className="share-doc-badge">{document.documentTitle}</div>
          <div className="share-doc-num">{document.documentNumber}</div>
          {document.projectTitle && (
            <div className="share-project-title">
              Project: <strong>{document.projectTitle}</strong>
            </div>
          )}
          <dl className="share-dates">
            <div>
              <dt>Issued:</dt>
              <dd>{formatDateStable(document.issuedAt)}</dd>
            </div>
            {document.expiresAt && (
              <div>
                <dt>Valid Through:</dt>
                <dd>{formatDateStable(document.expiresAt)}</dd>
              </div>
            )}
          </dl>
        </div>
      </section>

      <hr className="share-divider" />

      {/* Client & Property Blocks */}
      <section className="share-parties-grid">
        <div className="share-party-card">
          <h3>{document.client.heading}</h3>
          {document.client.lines.map((line, idx) => (
            <p key={idx}>{line}</p>
          ))}
        </div>
        <div className="share-party-card">
          <h3>{document.property.heading}</h3>
          {document.property.lines.map((line, idx) => (
            <p key={idx}>{line}</p>
          ))}
        </div>
      </section>

      {/* Line Items */}
      <section className="share-items-section">
        {document.detailLevel === 'summary' ? (
          <table className="share-table">
            <thead>
              <tr>
                <th scope="col">Scope Group</th>
                <th scope="col" className="text-right">
                  Items
                </th>
                <th scope="col" className="text-right">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {document.groups.map((group, idx) => (
                <tr key={idx}>
                  <td>
                    <strong>{group.label}</strong>
                    {group.optionalCents > 0 && (
                      <span className="share-optional-note">
                        {' '}
                        ({formatCents(group.optionalCents)} optional)
                      </span>
                    )}
                  </td>
                  <td className="text-right">{group.lineCount}</td>
                  <td className="text-right">{formatCents(group.subtotalCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="share-table-wrapper">
            <table className="share-table">
              <thead>
                <tr>
                  <th scope="col">Description</th>
                  <th scope="col" className="text-right">
                    Qty
                  </th>
                  <th scope="col">Unit</th>
                  <th scope="col" className="text-right">
                    Unit Price
                  </th>
                  <th scope="col" className="text-right">
                    Amount
                  </th>
                </tr>
              </thead>
              <tbody>
                {document.lines.map((line, idx) => (
                  <tr key={idx} className={line.isOptional ? 'row-optional' : ''}>
                    <td>
                      <div className="share-line-desc">
                        {line.description}
                        {line.isOptional && <span className="share-badge-opt">Optional</span>}
                      </div>
                      {line.derivation && <div className="share-line-deriv">{line.derivation}</div>}
                      {line.groupLabel && <div className="share-line-group">{line.groupLabel}</div>}
                    </td>
                    <td className="text-right">{line.quantity}</td>
                    <td>{line.unit}</td>
                    <td className="text-right">{formatCents(line.unitPriceCents)}</td>
                    <td className="text-right">
                      {line.isOptional
                        ? `(${formatCents(line.amountCents)})`
                        : formatCents(line.amountCents)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Totals Breakdown */}
      <section className="share-totals-section">
        <dl className="share-totals-list">
          {document.totals.map((tot, idx) => (
            <div key={idx} className={tot.emphasis ? 'share-total-emphasis' : ''}>
              <dt>{tot.label}</dt>
              <dd>{formatCents(tot.amountCents)}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Terms & Client Notes */}
      {(document.notesToClient || document.terms) && (
        <section className="share-notes-section">
          {document.notesToClient && (
            <div className="share-note-block">
              <h3>Notes from Contractor</h3>
              <p>{document.notesToClient}</p>
            </div>
          )}
          {document.terms && (
            <div className="share-terms-block">
              <h3>Terms &amp; Conditions</h3>
              <p>{document.terms}</p>
            </div>
          )}
        </section>
      )}

      {/* Footer contact */}
      <footer className="share-footer">
        <p>
          Questions about this {document.documentTitle.toLowerCase()}? Contact{' '}
          <strong>{document.letterhead.companyName}</strong>
          {document.letterhead.phone && (
            <>
              {' '}
              at{' '}
              <a href={`tel:${document.letterhead.phone.replace(/[^0-9+]/g, '')}`}>
                {document.letterhead.phone}
              </a>
            </>
          )}
          {document.letterhead.email && (
            <>
              {' '}
              or <a href={`mailto:${document.letterhead.email}`}>{document.letterhead.email}</a>
            </>
          )}
          .
        </p>
      </footer>
    </>
  )
}
