import type { ReactNode } from 'react'
import { NEEDS_SIGNAL, useOnline } from '@/lib/offline/hooks'

/**
 * The hard boundary of offline mode (C17). Signatures, issuing a document and
 * payments create legal records: they are never queued and never faked. With
 * no signal every control inside this wrapper is disabled — a disabled
 * fieldset disables all of its buttons and inputs natively — and the reason
 * is said in plain words. With signal it is invisible.
 */
export default function NeedsSignal({ children }: { children: ReactNode }) {
  const online = useOnline()
  return (
    <fieldset className="signal-gate" disabled={!online}>
      {children}
      {!online && (
        <span className="needs-signal" role="note" data-testid="needs-signal">
          {NEEDS_SIGNAL}
        </span>
      )}
    </fieldset>
  )
}
