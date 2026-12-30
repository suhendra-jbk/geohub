// A PDF with one page that is one JPEG. Small enough to write by hand, so no PDF library is needed.

const PT_PER_MM = 72 / 25.4

/** UTF-16 as a hex string, so titles may hold any letter and need no escaping. */
const hex = (s: string) =>
  '<FEFF' +
  Array.from({ length: s.length }, (_, i) =>
    s.charCodeAt(i).toString(16).toUpperCase().padStart(4, '0')
  ).join('') +
  '>'

export interface PdfPage {
  jpeg: Uint8Array
  /** Size of the image in pixels. */
  px: [number, number]
  /** Size of the paper in millimetres. */
  mm: [number, number]
  title: string
}

export function jpegToPdf({ jpeg, px, mm, title }: PdfPage): Uint8Array {
  const enc = new TextEncoder()
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let at = 0
  const put = (p: string | Uint8Array) => {
    const b = typeof p === 'string' ? enc.encode(p) : p
    parts.push(b)
    at += b.length
  }
  const obj = (n: number, ...body: (string | Uint8Array)[]) => {
    offsets[n] = at
    put(`${n} 0 obj\n`)
    body.forEach(put)
    put('\nendobj\n')
  }
  const [w, h] = mm.map((v) => (v * PT_PER_MM).toFixed(2))
  const draw = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`

  put('%PDF-1.4\n')
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  obj(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 5 0 R /Resources << /XObject << /Im0 4 0 R >> >> >>`
  )
  obj(
    4,
    `<< /Type /XObject /Subtype /Image /Width ${px[0]} /Height ${px[1]} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    jpeg,
    '\nendstream'
  )
  obj(5, `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`)
  obj(6, `<< /Title ${hex(title)} /Producer (GeoHub) >>`)
  const xref = at
  put(`xref\n0 7\n0000000000 65535 f \n`)
  for (let n = 1; n < 7; n++) put(`${String(offsets[n]).padStart(10, '0')} 00000 n \n`)
  put(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`)

  const out = new Uint8Array(at)
  let i = 0
  for (const p of parts) {
    out.set(p, i)
    i += p.length
  }
  return out
}
