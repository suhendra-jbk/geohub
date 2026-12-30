// The addresses other programs read a dataset at, each with how to use it. Shown on the
// *Integrasi* tab of a dataset with geometry; tables have no address of this kind.
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Check, Copy, KeyRound } from 'lucide-react'
import { tx } from '../../i18n'
import type { PortalAsset } from '../../types/portal'

function Copyable({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="ad-api-copy">
      <code>{text}</code>
      <button
        className="ui-icon-btn sm"
        title={label}
        aria-label={label}
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setCopied(true)
            window.setTimeout(() => setCopied(false), 1500)
          })
        }}
      >
        {copied ? <Check size={14} strokeWidth={2} /> : <Copy size={14} strokeWidth={1.75} />}
      </button>
    </div>
  )
}

function Api({
  title,
  purpose,
  url,
  children
}: {
  title: string
  purpose: string
  url: string
  children: ReactNode
}) {
  return (
    <section className="ad-card ad-pad ad-api">
      <h2 className="ad-h">{title}</h2>
      <p>{purpose}</p>
      <Copyable text={url} label={tx('Salin URL {n}', 'Copy {n} URL', { n: title })} />
      {children}
    </section>
  )
}

export function IntegrationPanel({ asset }: { asset: PortalAsset }) {
  const isPublic = asset.access === 'public'
  const collection = `${window.location.origin}/ogc/collections/${asset.id}`
  const wfs = `${window.location.origin}/ogc/wfs/${asset.id}`
  const auth = isPublic ? '' : '-H "Authorization: Bearer API_KEY" '

  return (
    <div className="ad-apis">
      <p className="ad-api-access">
        <KeyRound size={16} strokeWidth={1.75} />
        <span>
          {isPublic
            ? tx(
                'Aset ini publik, jadi kedua URL bisa dibaca tanpa API key. Dengan API key, program membaca data sesuai izin Anda.',
                'This asset is public, so both URLs can be read without an API key. With an API key, a program reads the data your permissions allow.'
              )
            : tx(
                'Aset ini tidak publik, jadi program lain perlu API key. Key memakai izin Anda, dan key hanya-baca sudah cukup.',
                'This asset is not public, so other programs need an API key. A key uses your permissions, and a read-only key is enough.'
              )}{' '}
          <Link to="/settings/security">{tx('Kelola API key', 'Manage API keys')}</Link>
        </span>
      </p>

      <Api
        title="OGC API Features"
        purpose={tx(
          'Untuk skrip, aplikasi web, dan GIS terbaru. Data dikirim sebagai GeoJSON, hanya untuk dibaca.',
          'For scripts, web apps and recent GIS software. Data is sent as GeoJSON, read-only.'
        )}
        url={collection}
      >
        <ul>
          <li>
            {tx('Tambahkan', 'Add')} <code className="gh-code">/items</code>{' '}
            {tx('untuk mengambil fitur, atau', 'to get the features, or')}{' '}
            <code className="gh-code">/items/{'{id}'}</code> {tx('untuk satu fitur.', 'for one.')}
          </li>
          <li>
            {tx('Batasi hasil dengan', 'Narrow the result with')}{' '}
            <code className="gh-code">limit</code> {tx('(maksimal 10.000)', '(at most 10,000)')},{' '}
            <code className="gh-code">offset</code> {tx('dan', 'and')}{' '}
            <code className="gh-code">bbox=minLon,minLat,maxLon,maxLat</code>.
          </li>
          {!isPublic && (
            <li>
              {tx('Kirim API key di header', 'Send the API key in the header')}{' '}
              <code className="gh-code">Authorization: Bearer API_KEY</code>.
            </li>
          )}
        </ul>
        <h3>{tx('Contoh', 'Example')}</h3>
        <Copyable
          text={`curl ${auth}"${collection}/items?limit=100"`}
          label={tx('Salin contoh', 'Copy example')}
        />
      </Api>

      <Api
        title="WFS"
        purpose={tx(
          'Untuk ArcGIS Pro, QGIS, dan GIS desktop yang lebih lama. Memakai WFS 2.0, hanya untuk dibaca.',
          'For ArcGIS Pro, QGIS and older desktop GIS. Uses WFS 2.0, read-only.'
        )}
        url={wfs}
      >
        <ul>
          <li>
            <b>ArcGIS Pro:</b>{' '}
            {tx(
              'Insert → Connections → Server → New WFS Server, lalu tempel URL.',
              'Insert → Connections → Server → New WFS Server, then paste the URL.'
            )}
          </li>
          <li>
            <b>QGIS:</b>{' '}
            {tx(
              'Layer → Add Layer → Add WFS / OGC API - Features Layer → New, lalu tempel URL.',
              'Layer → Add Layer → Add WFS / OGC API - Features Layer → New, then paste the URL.'
            )}
          </li>
          {!isPublic && (
            <li>
              {tx(
                'Saat diminta masuk, isi API key hanya-baca sebagai kata sandi. Nama pengguna boleh apa saja. Key baca-tulis dan kata sandi akun GeoHub tidak diterima.',
                'When asked to sign in, enter a read-only API key as the password. Any user name will do. A read-write key and the password of your GeoHub account are not accepted.'
              )}
            </li>
          )}
          <li>
            {tx(
              'Filter kolom dan pengurutan di server belum didukung.',
              'Filtering by field and sorting on the server are not supported yet.'
            )}
          </li>
        </ul>
      </Api>
    </div>
  )
}
