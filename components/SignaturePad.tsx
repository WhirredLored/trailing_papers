import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Signature capture (C11): draw with a finger/stylus/mouse, or type a name.
 *
 * Pointer events cover touch, pen and mouse with one code path, and
 * `touch-action: none` on the canvas stops the page scrolling under a finger
 * that is trying to sign — the single most common failure of a phone signature
 * box. The canvas is backed at devicePixelRatio so strokes are crisp on a phone
 * without inflating the CSS size.
 */

export type SignatureValue =
  | { method: 'drawn'; imageDataUrl: string; typedName: null }
  | { method: 'typed'; imageDataUrl: null; typedName: string }
  | null

interface Props {
  defaultTypedName?: string
  disabled?: boolean
  onChange: (value: SignatureValue) => void
}

const CSS_HEIGHT = 160

export default function SignaturePad({ defaultTypedName = '', disabled = false, onChange }: Props) {
  const [mode, setMode] = useState<'drawn' | 'typed'>('drawn')
  const [typed, setTyped] = useState(defaultTypedName)
  const [hasInk, setHasInk] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const drawing = useRef(false)
  const last = useRef<{ x: number; y: number } | null>(null)
  const strokeCount = useRef(0)

  const setupCanvas = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ratio = Math.max(1, Math.min(3, window.devicePixelRatio || 1))
    const width = canvas.clientWidth
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(CSS_HEIGHT * ratio)
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.lineWidth = 2.2
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.strokeStyle = '#0f172a'
    strokeCount.current = 0
    setHasInk(false)
  }, [])

  useEffect(() => {
    if (mode !== 'drawn') return
    setupCanvas()
  }, [mode, setupCanvas])

  // Report the value upward whenever it changes.
  useEffect(() => {
    if (mode === 'typed') {
      const name = typed.trim()
      onChange(name ? { method: 'typed', imageDataUrl: null, typedName: name } : null)
    } else if (!hasInk) {
      onChange(null)
    }
  }, [mode, typed, hasInk, onChange])

  function point(e: React.PointerEvent<HTMLCanvasElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return
    e.currentTarget.setPointerCapture(e.pointerId)
    drawing.current = true
    last.current = point(e)
    const ctx = e.currentTarget.getContext('2d')
    if (ctx && last.current) {
      ctx.beginPath()
      ctx.arc(last.current.x, last.current.y, 1.1, 0, Math.PI * 2)
      ctx.fillStyle = '#0f172a'
      ctx.fill()
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current || disabled) return
    const ctx = e.currentTarget.getContext('2d')
    const p = point(e)
    if (ctx && last.current) {
      ctx.beginPath()
      ctx.moveTo(last.current.x, last.current.y)
      ctx.lineTo(p.x, p.y)
      ctx.stroke()
    }
    last.current = p
  }

  function onPointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return
    drawing.current = false
    last.current = null
    strokeCount.current += 1
    setHasInk(true)
    onChange({
      method: 'drawn',
      imageDataUrl: e.currentTarget.toDataURL('image/png'),
      typedName: null,
    })
  }

  return (
    <div className="sigpad">
      <div className="sigpad-tabs" role="tablist" aria-label="Signature method">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'drawn'}
          className={`sigpad-tab${mode === 'drawn' ? ' sigpad-tab--active' : ''}`}
          onClick={() => setMode('drawn')}
          disabled={disabled}
        >
          Draw
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'typed'}
          className={`sigpad-tab${mode === 'typed' ? ' sigpad-tab--active' : ''}`}
          onClick={() => setMode('typed')}
          disabled={disabled}
        >
          Type
        </button>
      </div>

      {mode === 'drawn' ? (
        <div className="sigpad-draw">
          <canvas
            ref={canvasRef}
            className="sigpad-canvas"
            style={{ height: CSS_HEIGHT }}
            aria-label="Signature drawing area. Sign with your finger, stylus or mouse."
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
          <div className="sigpad-baseline" aria-hidden="true">
            Sign above
          </div>
          <button
            type="button"
            className="btn-link sigpad-clear"
            onClick={setupCanvas}
            disabled={disabled || !hasInk}
          >
            Clear
          </button>
        </div>
      ) : (
        <div className="sigpad-type">
          <label className="field-label" htmlFor="sigpad-typed">
            Type your full name as your signature
          </label>
          <input
            id="sigpad-typed"
            className="field-input sigpad-typed-input"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            maxLength={200}
            autoComplete="name"
            disabled={disabled}
          />
          {typed.trim() && (
            <div className="sigpad-typed-preview" aria-hidden="true">
              {typed.trim()}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
