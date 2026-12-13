import { useState, type ReactNode } from 'react'

/**
 * One question per screen, big Next/Back buttons a gloved thumb can hit, and nothing
 * saved until the last step — so abandoning a wizard halfway leaves no half-made
 * records behind. Used for creating things; editing stays on ordinary forms.
 */
export type WizardStep = {
  title: string
  hint?: string
  /** Why Next is disabled, or null when the step is complete. */
  blocker?: string | null
  /** Steps that do not apply (e.g. "pick an address" for a brand-new client) are skipped. */
  skip?: boolean
  content: ReactNode
}

export default function Wizard({
  title,
  steps,
  finishLabel,
  busy,
  error,
  onFinish,
  onCancel,
}: {
  title: string
  steps: WizardStep[]
  finishLabel: string
  busy?: boolean
  error?: string | null
  onFinish: () => void
  onCancel?: () => void
}) {
  const live = steps.filter((s) => !s.skip)
  const [at, setAt] = useState(0)
  const i = Math.min(at, live.length - 1)
  const step = live[i]!
  const last = i === live.length - 1
  const blocked = Boolean(step.blocker)

  return (
    <main className="wiz-shell">
      <div className="wiz-head">
        <p className="wiz-kicker">{title}</p>
        <div className="wiz-progress" aria-hidden>
          {live.map((s, n) => (
            <span
              key={s.title}
              className={`wiz-dot${n < i ? ' wiz-dot--done' : ''}${n === i ? ' wiz-dot--on' : ''}`}
            />
          ))}
        </div>
        <p className="wiz-count">
          Step {i + 1} of {live.length}
        </p>
        <h1 className="wiz-title">{step.title}</h1>
        {step.hint ? <p className="wiz-hint">{step.hint}</p> : null}
      </div>

      <div className="wiz-body">{step.content}</div>

      {error ? (
        <p className="wiz-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="wiz-actions">
        {i > 0 ? (
          <button
            type="button"
            className="wiz-btn wiz-btn--back"
            onClick={() => setAt(i - 1)}
            disabled={busy}
          >
            Back
          </button>
        ) : onCancel ? (
          <button type="button" className="wiz-btn wiz-btn--back" onClick={onCancel}>
            Cancel
          </button>
        ) : (
          <span />
        )}
        <button
          type="button"
          className="wiz-btn wiz-btn--next"
          disabled={blocked || busy}
          title={step.blocker ?? undefined}
          onClick={() => (last ? onFinish() : setAt(i + 1))}
        >
          {busy ? 'Saving…' : last ? finishLabel : 'Next'}
        </button>
      </div>
      {blocked && step.blocker ? <p className="wiz-blocker">{step.blocker}</p> : null}
    </main>
  )
}

/** A big tappable choice card. */
export function Choice({
  selected,
  onSelect,
  title,
  detail,
}: {
  selected: boolean
  onSelect: () => void
  title: string
  detail?: ReactNode
}) {
  return (
    <button
      type="button"
      className={`wiz-choice${selected ? ' wiz-choice--on' : ''}`}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <span className="wiz-choice-title">{title}</span>
      {detail ? <span className="wiz-choice-detail">{detail}</span> : null}
    </button>
  )
}
