// Images of an app (logo, image widget): an https link, or an uploaded file kept in the app itself as a
// data URL. That way it is saved, copied and shared with the app and needs no access rules of its own.
import { tx } from '../i18n'

export const IMAGE_TYPES = 'image/png,image/jpeg,image/webp,image/svg+xml'
const UPLOADED = /^data:image\/(png|jpeg|webp|svg\+xml);base64,[a-z0-9+/=]+$/i
/** The API refuses an app over 1 MB; the rest is for the app's own settings. */
const APP_IMAGES_MAX = 900 * 1024

export const LOGO = { side: 512, bytes: 100 * 1024 }
export const PICTURE = { side: 1600, bytes: 300 * 1024 }
export type ImageLimit = typeof LOGO

export const isUploaded = (url: string | undefined): boolean => !!url && UPLOADED.test(url)

/** What may be shown: an uploaded image or an http(s) or same-origin link. */
export function imageUrl(url: string | undefined): string | null {
  const s = url?.trim()
  if (!s) return null
  return UPLOADED.test(s) || /^https?:\/\//i.test(s) || /^\/(?!\/)/.test(s) ? s : null
}

/** Sizes to try, from large to small, for an image that has to fit in `side` pixels. */
export function fitSizes(width: number, height: number, side: number): [number, number][] {
  const first = Math.min(1, side / Math.max(width, height))
  return [1, 0.75, 0.5, 0.35, 0.25].map((k) => [
    Math.max(1, Math.round(width * first * k)),
    Math.max(1, Math.round(height * first * k))
  ])
}

const dataUrl = (b: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(r.result as string)
    r.onerror = () => reject(r.error)
    r.readAsDataURL(b)
  })

const unreadable = () =>
  new Error(
    tx(
      'File ini bukan gambar PNG, JPEG, WebP, atau SVG yang bisa dibaca.',
      'This file is not a readable PNG, JPEG, WebP or SVG image.'
    )
  )

/** The file as a data URL, made smaller when it is over the limit. */
export async function readImage(file: File, limit: ImageLimit): Promise<string> {
  if (!IMAGE_TYPES.split(',').includes(file.type)) throw unreadable()
  const src = URL.createObjectURL(file)
  try {
    const img = new Image()
    img.src = src
    await img.decode().catch(() => {
      throw unreadable()
    })
    // An SVG without a size of its own has none here.
    const w = img.naturalWidth || limit.side
    const h = img.naturalHeight || limit.side
    const small = file.type === 'image/svg+xml' || Math.max(w, h) <= limit.side
    if (small && file.size <= limit.bytes) return await dataUrl(file)
    const canvas = document.createElement('canvas')
    for (const [cw, ch] of fitSizes(w, h, limit.side)) {
      canvas.width = cw
      canvas.height = ch
      canvas.getContext('2d')!.drawImage(img, 0, 0, cw, ch)
      // A browser that cannot write WebP gives a PNG.
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/webp', 0.85))
      if (blob && blob.size <= limit.bytes) return await dataUrl(blob)
    }
    throw new Error(
      tx(
        'Gambar terlalu besar, juga setelah diperkecil.',
        'The image is too large, even after making it smaller.'
      )
    )
  } finally {
    URL.revokeObjectURL(src)
  }
}

/** Throws when the app would get too large to save with `next` in place of `current`. */
export function checkRoom(app: unknown, current: string | undefined, next: string) {
  if (JSON.stringify(app).length - (current?.length ?? 0) + next.length > APP_IMAGES_MAX)
    throw new Error(
      tx(
        'Gambar di aplikasi ini sudah terlalu banyak. Hapus salah satu, atau pakai tautan https.',
        'This app already has too many images. Remove one, or use an https link.'
      )
    )
}
