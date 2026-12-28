import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import { tx } from '../i18n'

const WIDTH = 900
const HEIGHT = 360

/**
 * A signature drawn with a finger, a pen or the mouse, as one PNG file. White paper and dark ink in
 * either theme, so it can be read in the dark theme and in print.
 */
export function SignatureField({
  file,
  label,
  disabled,
  onChange
}: {
  file?: File
  label: string
  disabled?: boolean
  onChange: (file: File | null) => void
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const last = useRef<{ x: number; y: number } | null>(null)
  // Making the PNG takes a moment; one of an older stroke must not replace a newer one.
  const turn = useRef(0)
  /** The file drawn here; any other one was there before and is shown as a picture. */
  const [own, setOwn] = useState<File | null>(null)
  const earlier = file && file !== own ? file : null
  const [src, setSrc] = useState('')
  useEffect(() => {
    if (!earlier) return setSrc('')
    const url = URL.createObjectURL(earlier)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [earlier])

  const paper = () => {
    const c = canvas.current?.getContext('2d')
    if (!c) return
    c.fillStyle = '#fff'
    c.fillRect(0, 0, WIDTH, HEIGHT)
    c.strokeStyle = c.fillStyle = '#111827'
    c.lineWidth = 5
    c.lineCap = c.lineJoin = 'round'
  }
  useEffect(paper, [earlier])

  const at = (e: { clientX: number; clientY: number }) => {
    const box = canvas.current!.getBoundingClientRect()
    return {
      x: ((e.clientX - box.left) / box.width) * WIDTH,
      y: ((e.clientY - box.top) / box.height) * HEIGHT
    }
  }
  const lineTo = (p: { x: number; y: number }) => {
    const c = canvas.current?.getContext('2d')
    if (!c || !last.current) return
    c.beginPath()
    c.moveTo(last.current.x, last.current.y)
    c.lineTo(p.x, p.y)
    c.stroke()
    last.current = p
  }
  const lift = () => {
    if (!last.current) return
    last.current = null
    const mine = ++turn.current
    canvas.current?.toBlob((png) => {
      if (!png || mine !== turn.current) return
      const f = new File([png], tx('tanda-tangan.png', 'signature.png'), { type: 'image/png' })
      setOwn(f)
      onChange(f)
    }, 'image/png')
  }
  const clear = () => {
    turn.current++
    last.current = null
    paper()
    setOwn(null)
    onChange(null)
  }

  return (
    <div className="field-signature">
      {earlier ? (
        src && <img src={src} alt={label} />
      ) : (
        <canvas
          ref={canvas}
          width={WIDTH}
          height={HEIGHT}
          role="img"
          aria-label={tx('Tempat menggambar: {l}', 'Drawing area: {l}', { l: label })}
          onPointerDown={(e) => {
            if (disabled || !e.isPrimary || e.button !== 0) return
            e.currentTarget.setPointerCapture(e.pointerId)
            last.current = at(e)
            lineTo({ x: last.current.x + 0.1, y: last.current.y }) // a dot, for a tap
          }}
          onPointerMove={(e) => {
            if (!last.current || !e.isPrimary) return
            // All the points since the last event, else a quick stroke gets corners.
            const points = e.nativeEvent.getCoalescedEvents?.() ?? []
            for (const p of points.length ? points : [e]) lineTo(at(p))
          }}
          onPointerUp={lift}
          onPointerCancel={lift}
        />
      )}
      {!disabled && (
        <div className="field-signature-foot">
          <small className="muted">
            {file
              ? tx('Sudah ditandatangani', 'Signed')
              : tx('Gambar tanda tangan di kotak ini', 'Draw the signature in this box')}
          </small>
          <button type="button" className="field-btn ghost" disabled={!file} onClick={clear}>
            <RotateCcw size={16} strokeWidth={1.75} /> {tx('Ulangi', 'Start over')}
          </button>
        </div>
      )}
    </div>
  )
}
