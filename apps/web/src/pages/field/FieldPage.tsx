// GeoHub Field — offline-first data collection, on a map or with forms alone (installable PWA).
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CloudOff,
  Download,
  Info,
  RefreshCw,
  UploadCloud,
  X
} from 'lucide-react'

import { Avatar, EnvBadge, Logo } from '../../components/ui'
import { Loading } from '../../components/ui/Loading'
import { useAuth } from '../../auth'
import { useBranding } from '../../branding'
import { db, type ConflictRecord, type DatasetMeta, type DeploymentMeta } from '../../field/db'
import { basemapAreas, type BasemapAreas } from '../../field/basemap'
import { downloadDeployment, legacyDatasets } from '../../field/deployments'
import { savedForms } from '../../field/forms'
import {
  datasetsOf,
  isGone,
  startAutoSync,
  subscribe,
  syncAll,
  type SyncState
} from '../../field/sync'
import { linkOf, listUnsent, type UnsentItem } from '../../field/unsent'
import { tx, useLanguage } from '../../i18n'
import { snappingSetting } from '../../lib/snappingSetting'
import { AccountTab } from './AccountTab'
import { IssuesTab } from './IssuesTab'
import { MapsTab, fmtTime } from './MapsTab'
import { RecordsScreen } from './RecordsScreen'
import { UnsentTab } from './UnsentTab'

// Only for collections with a map: it pulls in MapLibre.
const FieldMap = lazy(() => import('./FieldMap').then((m) => ({ default: m.FieldMap })))

const NO_AREAS: BasemapAreas = {}
const HAND = 'geohub_field_hand'
const fieldSnapping = snappingSetting('geohub_field_snapping')

export function FieldPage() {
  const { id: activeId } = useParams()
  const navigate = useNavigate()
  const { user, offline } = useAuth()
  useLanguage() // draws the page again when the language is changed on it
  const { appName } = useBranding()
  const params = useSearchParams()[0]
  const view = params.get('view')
  const showIssues = view === 'issues'
  const showUnsent = view === 'unsent'
  const showAccount = view === 'account'
  const [hand, setHand] = useState<'left' | 'right'>(() =>
    localStorage.getItem(HAND) === 'left' ? 'left' : 'right'
  )
  const [snapping, setSnapping] = useState(fieldSnapping.read)
  const [sync, setSync] = useState<SyncState | null>(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [deployments, setDeployments] = useState<DeploymentMeta[] | null>(null)
  const [legacy, setLegacy] = useState<DatasetMeta[]>([])
  const [datasets, setDatasets] = useState<DatasetMeta[]>([])
  const [unsent, setUnsent] = useState<UnsentItem[]>([])
  /** The map of every form that was not saved. */
  const [forms, setForms] = useState<string[]>([])
  const [areas, setAreas] = useState<Record<string, BasemapAreas>>({})
  const [issues, setIssues] = useState<ConflictRecord[]>([])
  const [busy, setBusy] = useState<{ id: string; done: number; total: number } | null>(null)
  const [msg, setMsg] = useState<{ text: string; err?: boolean; done?: boolean } | null>(null)

  const reload = useCallback(async () => {
    try {
      const list = await db.all<DeploymentMeta>('deployments')
      setLegacy(await legacyDatasets())
      setDatasets(await db.all<DatasetMeta>('datasets'))
      setIssues(await db.all<ConflictRecord>('conflicts'))
      setUnsent(await listUnsent())
      setForms((await savedForms().catch(() => [])).map((f) => f.deploymentId))
      setAreas(await basemapAreas().catch(() => ({})))
      setDeployments(list.sort((a, b) => a.title.localeCompare(b.title)))
    } catch (e) {
      setMsg({ text: (e as Error).message, err: true })
    }
  }, [])

  useEffect(() => {
    startAutoSync()
    const unsub = subscribe((s) => {
      setSync(s)
      if (!s.running) void reload()
    })
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      unsub()
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [reload])
  useEffect(() => {
    if (!activeId) void reload() // back from a map
  }, [activeId, reload])
  // Good news goes away by itself; what went wrong stays until it is read.
  useEffect(() => {
    if (!msg || msg.err) return
    const t = setTimeout(() => setMsg(null), 6000)
    return () => clearTimeout(t)
  }, [msg])

  const download = async (id: string, fresh = false) => {
    setBusy({ id, done: 0, total: 0 })
    setMsg(null)
    // Ask the browser not to clear this site's data when the device runs low on space.
    void navigator.storage?.persist?.().catch(() => false)
    try {
      const d = await downloadDeployment(id, (done, total) => setBusy({ id, done, total }), fresh)
      const states = Object.values(d.datasets)
      const missing = states.filter((s) => s !== 'ready').length
      setMsg({
        done: !missing,
        text: missing
          ? tx(
              '“{t}” diunduh, tetapi {n} dataset tidak bisa dipakai offline. Buka koleksinya untuk melihat sebabnya.',
              '“{t}” downloaded, but {n} datasets cannot be used offline. Open the collection to see why.',
              { t: d.title, n: missing }
            )
          : fresh
            ? tx('“{t}” sudah dimuat ulang.', '“{t}” was loaded again.', { t: d.title })
            : tx('“{t}” siap dipakai offline.', '“{t}” is ready for offline use.', { t: d.title })
      })
    } catch (e) {
      setMsg({
        text: isGone(e)
          ? tx(
              'Koleksi ini belum dibagikan ke Anda, atau sudah dihapus. Hubungi pengelolanya.',
              'This collection is not shared with you, or it was deleted. Contact its manager.'
            )
          : tx('Gagal mengunduh: {m}', 'Download failed: {m}', { m: (e as Error).message }),
        err: true
      })
    } finally {
      setBusy(null)
      await reload()
    }
  }

  const unsentOf = (d: DeploymentMeta, items = unsent) => {
    const ids = datasetsOf(d, datasets)
    return items.filter((x) => ids.has(x.assetId))
  }
  const syncOne = async (d: DeploymentMeta) => {
    if (!(await syncAll(d.id))) return // the error is shown by itself
    // Refused by the server, or waiting for a parent: a sync without an error can leave some.
    const left = unsentOf(d, await listUnsent()).length
    setMsg(
      left
        ? {
            text: tx(
              '“{t}”: {n} perubahan masih belum terkirim. Lihat daftarnya.',
              '“{t}”: {n} changes are still not sent. See the list.',
              { t: d.title, n: left }
            ),
            err: true
          }
        : { done: true, text: tx('“{t}” tersinkron.', '“{t}” is synced.', { t: d.title }) }
    )
  }

  const active = deployments?.find((d) => d.id === activeId)
  /** The collection whose unsent changes are listed; all of them without one. */
  const unsentMap = showUnsent ? deployments?.find((d) => d.id === params.get('map')) : undefined
  const notices = (
    <div className="field-toasts" role="status">
      {offline && (
        <div className="field-note">
          {tx(
            'Masuk dari cache. Login ulang saat online untuk sinkron.',
            'Signed in from cache. Sign in again when online to sync.'
          )}
        </div>
      )}
      {sync?.error && (
        <div className="field-note err">
          {tx('Sinkron gagal', 'Sync failed')}: {sync.error}
        </div>
      )}
      {msg && (
        <button className={`field-note ${msg.err ? 'err' : ''}`} onClick={() => setMsg(null)}>
          {msg.err ? (
            <AlertTriangle size={18} strokeWidth={1.75} />
          ) : msg.done ? (
            <CheckCircle2 size={18} strokeWidth={1.75} />
          ) : (
            <Info size={18} strokeWidth={1.75} />
          )}
          <span className="grow">{msg.text}</span>
          <X size={16} strokeWidth={1.75} />
        </button>
      )}
    </div>
  )

  const usable = activeId && active && active.status !== 'partial' ? active : undefined
  if (usable && !usable.targets)
    return (
      <div className="field-root">
        <Suspense fallback={<Loading />}>
          <FieldMap
            key={usable.id}
            deployment={usable}
            areas={areas[usable.id] ?? NO_AREAS}
            online={online}
            sync={sync}
            issues={issues.length}
            hand={hand}
            snapping={snapping}
            onChanged={() => void reload()}
            onMessage={(text, done) => setMsg({ text, done })}
          />
        </Suspense>
        {notices}
      </div>
    )

  const home = !activeId && !showIssues && !showUnsent && !showAccount
  return (
    <div className="field-root low-toasts">
      <header className="field-header">
        {!home ? (
          <>
            <Link
              to="/field"
              className="field-icon"
              title={tx('Kembali ke daftar', 'Back to the list')}
              aria-label={tx('Kembali ke daftar', 'Back to the list')}
            >
              <ArrowLeft size={20} strokeWidth={1.75} />
            </Link>
            <strong className="grow">
              {showIssues
                ? tx('Masalah sinkron', 'Sync issues')
                : showUnsent
                  ? tx('Belum terkirim', 'Not sent') + (unsentMap ? ` · ${unsentMap.title}` : '')
                  : showAccount
                    ? tx('Akun & pengaturan', 'Account & settings')
                    : (active?.title ?? '')}
            </strong>
          </>
        ) : (
          <Link to="/" className="field-brand grow">
            <Logo compact />
            <span className="field-brand-name">
              {appName} <span>Field</span>
            </span>
            <EnvBadge />
          </Link>
        )}
        {!home && (
          <button
            className="field-icon"
            disabled={!online || sync?.running}
            onClick={() => void syncAll()}
            title={tx('Sinkronkan', 'Sync')}
            aria-label={tx('Sinkronkan', 'Sync')}
          >
            <RefreshCw size={18} strokeWidth={1.75} className={sync?.running ? 'spin' : ''} />
          </button>
        )}
        {!showAccount && user && (
          <Link
            to="/field?view=account"
            className="field-icon"
            title={tx('Akun & pengaturan', 'Account & settings')}
            aria-label={tx('Akun & pengaturan', 'Account & settings')}
          >
            <Avatar name={user.name} size={32} />
          </Link>
        )}
      </header>

      <main className="field-main">
        {showIssues ? (
          <IssuesTab
            issues={issues}
            datasetOf={(x) => datasets.find((m) => m.id === x)}
            onChanged={reload}
          />
        ) : showUnsent ? (
          <UnsentTab
            items={unsentMap ? unsentOf(unsentMap) : unsent}
            linkOf={(item) => linkOf(item, unsentMap ? [unsentMap] : (deployments ?? []))}
          />
        ) : showAccount ? (
          <AccountTab
            online={online}
            sync={sync}
            hand={hand}
            onHand={(h) => {
              localStorage.setItem(HAND, h)
              setHand(h)
            }}
            snapping={snapping}
            onSnapping={(on) => {
              fieldSnapping.write(on)
              setSnapping(on)
            }}
          />
        ) : usable ? (
          <RecordsScreen
            key={usable.id}
            deployment={usable}
            unsent={unsentOf(usable).length}
            issues={issues.length}
            onChanged={() => void reload()}
            onMessage={(text, done) => setMsg({ text, done })}
          />
        ) : activeId ? (
          deployments && (
            <div className="field-empty">
              <Download size={28} strokeWidth={1.75} />
              <span>
                {active
                  ? tx('Unduhan “{t}” belum selesai.', 'The download of “{t}” is not finished.', {
                      t: active.title
                    })
                  : tx(
                      'Koleksi ini belum ada di perangkat. Unduh dulu agar bisa dipakai offline.',
                      'This collection is not on this device yet. Download it to use it offline.'
                    )}
              </span>
              <button
                className="field-btn"
                disabled={!online || !!busy}
                onClick={() => void download(activeId)}
              >
                {busy?.id === activeId
                  ? `${tx('Mengunduh', 'Downloading')} ${busy.done + 1}/${Math.max(busy.total, 1)}`
                  : online
                    ? tx('Unduh', 'Download')
                    : tx('Butuh koneksi', 'Needs a connection')}
              </button>
            </div>
          )
        ) : !deployments ? (
          <Loading />
        ) : (
          <>
            <div className="field-status">
              <div className="field-status-head">
                <span
                  className={`field-card-icon ${!online ? 'off' : unsent.length || issues.length ? 'wait' : ''}`}
                >
                  {!online ? (
                    <CloudOff size={22} strokeWidth={1.5} />
                  ) : unsent.length || issues.length ? (
                    <UploadCloud size={22} strokeWidth={1.5} />
                  ) : (
                    <CheckCircle2 size={22} strokeWidth={1.5} />
                  )}
                </span>
                <span className="grow">
                  <strong>
                    {sync?.running
                      ? tx('Menyinkronkan…', 'Syncing…')
                      : unsent.length || issues.length
                        ? tx('Ada yang belum beres', 'Not everything is sent')
                        : tx('Semua perubahan terkirim', 'All changes sent')}
                  </strong>
                  <span className="field-state">
                    <i className={`field-dot ${online ? 'on' : 'off'}`} />
                    {online ? 'Online' : 'Offline'}
                    {sync?.lastSync && ` · ${fmtTime(sync.lastSync)}`}
                  </span>
                </span>
                <button
                  className="field-icon outlined"
                  disabled={!online || sync?.running}
                  onClick={() => void syncAll()}
                  title={tx('Sinkronkan', 'Sync')}
                  aria-label={tx('Sinkronkan', 'Sync')}
                >
                  <RefreshCw size={18} strokeWidth={1.75} className={sync?.running ? 'spin' : ''} />
                </button>
              </div>
              {unsent.length > 0 && (
                <Link to="/field?view=unsent" className="field-status-row">
                  <UploadCloud size={18} strokeWidth={1.75} />
                  <span className="grow">
                    {tx('{n} perubahan belum terkirim', '{n} changes not sent', {
                      n: unsent.length
                    })}
                  </span>
                  <ChevronRight size={16} strokeWidth={1.75} />
                </Link>
              )}
              {issues.length > 0 && (
                <Link to="/field?view=issues" className="field-status-row warn">
                  <AlertTriangle size={18} strokeWidth={1.75} />
                  <span className="grow">
                    {tx('{n} perubahan perlu diperiksa', '{n} changes need a look', {
                      n: issues.length
                    })}
                  </span>
                  <ChevronRight size={16} strokeWidth={1.75} />
                </Link>
              )}
            </div>
            <MapsTab
              deployments={deployments}
              legacy={legacy}
              unsent={(d) => unsentOf(d).length}
              areas={areas}
              forms={(d) => forms.filter((id) => id === d.id).length}
              online={online}
              sync={sync}
              busy={busy}
              onOpen={(id) => {
                // With one form there is nothing to choose: straight to filling it in.
                const one = deployments?.find((d) => d.id === id)?.targets?.length === 1
                navigate(`/field/${id}${one ? '?fill=1' : ''}`)
              }}
              onDownload={(id) => void download(id)}
              onReload={(id) => void download(id, true)}
              onSync={(d) => void syncOne(d)}
              onChanged={reload}
              onMessage={(text) => setMsg({ text })}
            />
          </>
        )}
      </main>
      {notices}
    </div>
  )
}
