import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Check,
  ClipboardList,
  Copy,
  Database,
  Layers,
  Map as MapIcon,
  QrCode,
  X
} from 'lucide-react'
import { fetchAsset } from '../../services/api'
import {
  bindForm,
  deploymentMapId,
  deploymentTargets,
  editableDatasets,
  fieldUrl,
  formBindingsOf,
  removeTarget,
  targetDatasets
} from '../../services/api/fieldDeployments'
import { fieldLayerMode } from '../../lib/fieldLayers'
import type { LayerItem } from '../../types/map'
import type { PortalAsset } from '../../types/portal'
import { tx } from '../../i18n'
import { confirmDialog } from '../dialogs'
import { errMsg } from './AssetPanels'
import { FormChoices } from './FormChoices'

const roleOf = (l: LayerItem): string => {
  const mode = fieldLayerMode(l)
  if (mode === 'online') return tx('hanya online', 'online only')
  return mode === 'dataset' && l.fieldEditable
    ? tx('bisa diedit', 'editable')
    : tx('hanya-baca', 'read-only')
}

/** What a Field collection offers: its map with the role of each layer or its datasets, the forms, and the link officers open. */
export function FieldDeploymentPanel({ asset }: { asset: PortalAsset }) {
  const mapId = deploymentMapId(asset)
  const [map, setMap] = useState<PortalAsset | null | undefined>(undefined)
  const [qr, setQr] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [forms, setForms] = useState(() => formBindingsOf(asset))
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const canEdit = asset.permission === 'edit' || asset.permission === 'manage'
  const [targets, setTargets] = useState(() => deploymentTargets(asset))
  const [datasets, setDatasets] = useState<Awaited<ReturnType<typeof targetDatasets>> | null>(null)
  const targetKey = targets?.join()
  useEffect(() => {
    if (!targetKey) return
    let alive = true
    targetDatasets(targetKey.split(','))
      .then((list) => alive && setDatasets(list))
      .catch((e) => alive && setFormError(errMsg(e)))
    return () => {
      alive = false
    }
  }, [targetKey])
  const store = async (change: Promise<PortalAsset>) => {
    setSaving(true)
    setFormError(null)
    try {
      const now = await change
      setForms(formBindingsOf(now))
      setTargets(deploymentTargets(now))
    } catch (e) {
      setFormError(errMsg(e))
    } finally {
      setSaving(false)
    }
  }
  const remove = async (id: string, title: string) => {
    const ok = await confirmDialog({
      title: tx('Keluarkan “{t}” dari koleksi?', 'Take “{t}” out of the collection?', { t: title }),
      message: tx(
        'Datanya tetap ada di katalog. Perubahan yang belum terkirim dari perangkat petugas tetap dikirim.',
        'Its data stays in the catalogue. Unsent changes on the officers’ devices are still sent.'
      ),
      confirmLabel: tx('Keluarkan', 'Take out')
    })
    if (ok) await store(removeTarget(asset.id, id))
  }
  const url = fieldUrl(asset.id)

  useEffect(() => {
    setMap(undefined)
    if (!mapId) return
    fetchAsset(mapId)
      .then(setMap)
      .catch(() => setMap(null))
  }, [mapId])
  useEffect(() => {
    let alive = true
    void import('qrcode-generator').then(({ default: qrcode }) => {
      const q = qrcode(0, 'M')
      q.addData(url)
      q.make()
      if (alive) setQr(q.createDataURL(5, 2))
    })
    return () => {
      alive = false
    }
  }, [url])

  const layers = (Array.isArray(map?.config?.layers) ? map.config.layers : []) as LayerItem[]
  return (
    <>
      <section className="ad-section">
        <div className="ad-section-head">
          <h2>
            <QrCode size={16} strokeWidth={1.75} /> {tx('Buka di ponsel', 'Open on a phone')}
          </h2>
        </div>
        <div className="ad-handoff">
          {qr && <img src={qr} alt={tx('Kode QR tautan Field', 'QR code of the Field link')} />}
          <div>
            <p className="gh-muted">
              {targets
                ? tx(
                    'Pindai kode atau kirim tautannya. Petugas masuk dengan akunnya sendiri, dan membutuhkan akses ke koleksi ini, dataset di dalamnya, dan formulirnya.',
                    'Scan the code or send the link. Officers sign in with their own account, and need access to this collection, the datasets in it and its forms.'
                  )
                : tx(
                    'Pindai kode atau kirim tautannya. Petugas masuk dengan akunnya sendiri, dan membutuhkan akses ke koleksi ini, petanya, dataset di dalamnya, dan formulirnya.',
                    'Scan the code or send the link. Officers sign in with their own account, and need access to this collection, its map, the datasets in it and its forms.'
                  )}
            </p>
            <span className="ad-inline">
              <code>{url}</code>
              <button
                className="ui-icon-btn sm"
                title={tx('Salin tautan', 'Copy link')}
                onClick={() => {
                  void navigator.clipboard?.writeText(url).then(() => {
                    setCopied(true)
                    window.setTimeout(() => setCopied(false), 1500)
                  })
                }}
              >
                {copied ? (
                  <Check size={14} strokeWidth={2} />
                ) : (
                  <Copy size={14} strokeWidth={1.75} />
                )}
              </button>
            </span>
          </div>
        </div>
      </section>
      {targets && (
        <section className="ad-section">
          <div className="ad-section-head">
            <h2>
              <Database size={16} strokeWidth={1.75} />{' '}
              {tx('Dataset (tanpa peta)', 'Datasets (no map)')}
            </h2>
          </div>
          <ol className="ad-layers">
            {targets.map((id, i) => {
              const found = datasets?.find((d) => d.id === id)
              const title =
                found?.asset?.title ??
                (found ? tx('(tidak tersedia)', '(not available)') : tx('Memuat…', 'Loading…'))
              return (
                <li key={id}>
                  <span className="ad-layer-idx">{i + 1}</span>
                  <div className="ad-layer-main">
                    <span className="ad-layer-title">
                      {found?.asset ? <Link to={`/catalogue/item/${id}`}>{title}</Link> : title}
                    </span>
                  </div>
                  {canEdit && targets.length > 1 && (
                    <button
                      className="ui-icon-btn sm"
                      disabled={saving}
                      title={tx('Keluarkan {t}', 'Take out {t}', { t: title })}
                      aria-label={tx('Keluarkan {t}', 'Take out {t}', { t: title })}
                      onClick={() => void remove(id, title)}
                    >
                      <X size={14} strokeWidth={1.75} />
                    </button>
                  )}
                </li>
              )
            })}
          </ol>
          <p className="gh-muted">
            {tx(
              'Tambahkan formulir lain lewat “Kirim ke GeoHub Field” di halaman formulirnya.',
              'Add another form with “Send to GeoHub Field” on the page of that form.'
            )}
          </p>
        </section>
      )}
      {!targets && (
        <section className="ad-section">
          <div className="ad-section-head">
            <h2>
              <Layers size={16} strokeWidth={1.75} /> {tx('Peta dan layer', 'Map and layers')}
            </h2>
          </div>
          {map === null && (
            <div className="gh-alert err">
              {tx(
                'Petanya sudah dihapus atau Anda tidak punya akses. Petugas tanpa akses ke peta juga tidak bisa membukanya di Field.',
                'The map was deleted or you have no access to it. Officers without access to the map cannot open it in Field either.'
              )}
            </div>
          )}
          {map && (
            <>
              <p>
                <Link to={`/catalogue/item/${map.id}`} className="ad-inline">
                  <MapIcon size={14} strokeWidth={1.75} /> {map.title}
                </Link>
              </p>
              {layers.length === 0 ? (
                <p className="gh-muted">{tx('Belum ada layer.', 'No layers yet.')}</p>
              ) : (
                <ol className="ad-layers">
                  {layers.map((l, i) => (
                    <li key={l.id}>
                      <span className="ad-layer-idx">{i + 1}</span>
                      <div className="ad-layer-main">
                        <span className="ad-layer-title">{l.name}</span>
                      </div>
                      <span className="ad-chip">{roleOf(l)}</span>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </section>
      )}
      {(map || datasets) && (
        <section className="ad-section">
          <div className="ad-section-head">
            <h2>
              <ClipboardList size={16} strokeWidth={1.75} /> {tx('Formulir', 'Forms')}
            </h2>
          </div>
          <p className="gh-muted">
            {tx(
              'Formulir yang diisi petugas saat menambah atau mengubah data. Perubahan sampai ke perangkat saat sinkron.',
              'What officers fill in when they add or change data. A change reaches the devices when they sync.'
            )}
          </p>
          {formError && <div className="gh-alert err">{formError}</div>}
          <FormChoices
            datasets={
              targets
                ? (datasets ?? []).flatMap((d) =>
                    d.asset && targets.includes(d.id) ? [{ id: d.id, title: d.asset.title }] : []
                  )
                : editableDatasets(layers)
            }
            value={forms}
            disabled={!canEdit || saving}
            onChange={(dataset, form) => void store(bindForm(asset.id, dataset, form))}
          />
        </section>
      )}
    </>
  )
}
