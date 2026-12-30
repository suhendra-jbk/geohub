import { useEffect, useState } from 'react'
import { Lock, Building2, Globe2 } from 'lucide-react'
import {
  deleteShare,
  deleteShareWithRelated,
  fetchMembers,
  fetchTeams,
  listShares,
  putShare,
  putShareWithRelated,
  setAccessWithRelated,
  updateAsset
} from '../../services/api'
import type { AssetShare, OrgMember, PortalAsset, PortalTeam } from '../../types/portal'
import { can } from '../../types/portal'
import { useAuth } from '../../auth'
import { tx } from '../../i18n'
import { runForAll } from '../../lib/bulk'
import { errMsg, ShareFields, toShare, type ShareDraft } from '../asset/AssetPanels'
import { Loading } from '../ui/Loading'
import { Modal } from '../ui/Modal'
import '../datasource/datasource.css'

/** These need a sign-in; the API refuses to make them public. */
const NEVER_PUBLIC = ['field', 'form', 'datasource']

const ACCESS = [
  { id: 'private', icon: Lock, label: () => tx('Privat', 'Private') },
  { id: 'org', icon: Building2, label: () => tx('Organisasi', 'Organization') },
  { id: 'public', icon: Globe2, label: () => tx('Publik', 'Public') }
] as const

const PERMISSION: Record<string, () => string> = {
  view: () => tx('Lihat', 'View'),
  edit: () => 'Edit',
  manage: () => tx('Kelola', 'Manage')
}

const keyOf = (s: AssetShare) => `${s.principal_type}:${s.principal_id}`

/**
 * Sharing of several assets. Nothing changes before Apply: one click here could undo the
 * different settings of many assets.
 */
export function ShareManyDialog({
  assets,
  onDone,
  onClose
}: {
  assets: PortalAsset[]
  /** With the assets that could not be changed (completely): they are left to try again. */
  onDone: (failed: PortalAsset[], skipped: string[]) => void
  onClose: () => void
}) {
  const { user } = useAuth()
  const [access, setAccess] = useState<PortalAsset['access'] | null>(null)
  const [draft, setDraft] = useState<ShareDraft>({ type: 'team', id: '', perm: 'view', until: '' })
  const [revoke, setRevoke] = useState<string[]>([])
  const [withRelated, setWithRelated] = useState(true)
  const [members, setMembers] = useState<OrgMember[]>([])
  const [teams, setTeams] = useState<PortalTeam[]>([])
  const [shares, setShares] = useState<Map<string, AssetShare[]> | null>(null)
  const [unread, setUnread] = useState(false)
  const [done, setDone] = useState<number | null>(null)
  const [errors, setErrors] = useState<{ title: string; text: string }[]>([])
  const busy = done !== null

  useEffect(() => {
    let alive = true
    fetchMembers()
      .then((m) => alive && setMembers(m))
      .catch(() => {})
    fetchTeams()
      .then((t) => alive && setTeams(t))
      .catch(() => {})
    const found = new Map<string, AssetShare[]>()
    void runForAll(assets, async (a) => found.set(a.id, await listShares(a.id))).then((failed) => {
      if (!alive) return
      setShares(found)
      setUnread(failed.length > 0)
    })
    return () => {
      alive = false
    }
    // Only for the assets it was opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const datasets = assets.some((a) => a.type === 'dataset')
  const never = assets.filter((a) => NEVER_PUBLIC.includes(a.type)).length
  const people = new Map<string, AssetShare[]>()
  for (const s of assets.flatMap((a) => shares?.get(a.id) ?? []))
    people.set(keyOf(s), [...(people.get(keyOf(s)) ?? []), s])

  const apply = async () => {
    setErrors([])
    setDone(0)
    const skipped = new Set<string>()
    const failed = await runForAll(
      assets,
      async (a) => {
        const related = withRelated && a.type === 'dataset'
        const note = (r: unknown) => {
          const left = (r as { related?: { skipped: { id: string; title: string | null }[] } })
            ?.related?.skipped
          for (const x of left ?? []) skipped.add(x.title ?? x.id.slice(0, 8))
        }
        if (access && (related || access !== a.access))
          note(await (related ? setAccessWithRelated(a.id, access) : updateAsset(a.id, { access })))
        for (const s of shares?.get(a.id) ?? [])
          if (revoke.includes(keyOf(s)))
            note(
              await (related ? deleteShareWithRelated : deleteShare)(
                a.id,
                s.principal_type,
                s.principal_id
              )
            )
        if (draft.id) note(await (related ? putShareWithRelated : putShare)(a.id, toShare(draft)))
      },
      setDone
    )
    setDone(null)
    onDone(
      failed.map((f) => f.item),
      [...skipped]
    )
    if (failed.length)
      setErrors(failed.map((f) => ({ title: f.item.title, text: errMsg(f.error) })))
    else onClose()
  }

  return (
    <Modal
      title={tx('Atur berbagi untuk {n} aset', 'Sharing of {n} assets', { n: assets.length })}
      onClose={onClose}
      busy={busy}
      className="ws-share"
    >
      <h3>{tx('Akses dasar', 'Base access')}</h3>
      <div className="gh-seg" role="group" aria-label={tx('Akses dasar', 'Base access')}>
        <button
          type="button"
          className={access ? '' : 'active'}
          aria-pressed={!access}
          disabled={busy}
          onClick={() => setAccess(null)}
        >
          {tx('Jangan ubah', 'Keep')}
        </button>
        {ACCESS.map((o) => (
          <button
            key={o.id}
            type="button"
            className={access === o.id ? 'active' : ''}
            aria-pressed={access === o.id}
            disabled={
              busy ||
              (o.id === 'org' && !can(user, 'share:org')) ||
              (o.id === 'public' && (never > 0 || !can(user, 'share:public')))
            }
            onClick={() => setAccess(o.id)}
          >
            <o.icon size={14} strokeWidth={1.75} /> {o.label()}
          </button>
        ))}
      </div>
      <p className="gh-muted small">
        {tx('Sekarang:', 'Now:')}{' '}
        {ACCESS.map((o) => ({ o, n: assets.filter((a) => a.access === o.id).length }))
          .filter((x) => x.n)
          .map((x) => `${x.n} ${x.o.label().toLowerCase()}`)
          .join(', ')}
        .{' '}
        {never > 0 &&
          tx(
            '{n} aset yang dipilih tidak bisa publik (peta lapangan, formulir, atau sumber data).',
            '{n} of the selected assets cannot be public (field maps, forms or data sources).',
            { n: never }
          )}
        {!never &&
          !can(user, 'share:public') &&
          tx('Peran Anda tidak boleh membuat aset publik.', 'Your role cannot make assets public.')}
      </p>

      <h3>{tx('Bagikan kepada', 'Share with')}</h3>
      <div className="gh-row">
        <ShareFields
          value={draft}
          onChange={setDraft}
          teams={teams}
          members={members.filter((m) => m.id !== user?.id && m.status === 'active')}
        />
      </div>

      <h3>{tx('Sudah dibagikan kepada', 'Already shared with')}</h3>
      {!shares ? (
        <Loading />
      ) : (
        <>
          {unread && (
            <div className="gh-alert err" role="alert">
              {tx(
                'Daftar ini tidak lengkap: sebagian aset tidak dapat dibaca.',
                'This list is not complete: some assets could not be read.'
              )}
            </div>
          )}
          {people.size === 0 && (
            <p className="gh-muted">
              {tx('Belum dibagikan ke pengguna atau tim.', 'Not shared with users or teams yet.')}
            </p>
          )}
          <ul className="ws-share-list">
            {[...people].map(([key, list]) => {
              const name = list[0].principal_name ?? list[0].principal_id.slice(0, 8)
              const same = list.every((s) => s.permission === list[0].permission)
              const off = revoke.includes(key)
              return (
                <li key={key} className={off ? 'off' : ''}>
                  <span>
                    <strong>{name}</strong>
                    <span className="gh-muted small">
                      {list[0].principal_type === 'team'
                        ? tx('Tim', 'Team')
                        : tx('Pengguna', 'User')}
                      {' · '}
                      {same
                        ? (PERMISSION[list[0].permission]?.() ?? list[0].permission)
                        : tx('Izin beragam', 'Different permissions')}
                      {' · '}
                      {tx('{a} dari {b} aset', '{a} of {b} assets', {
                        a: list.length,
                        b: assets.length
                      })}
                    </span>
                  </span>
                  <button
                    type="button"
                    className="gh-btn ghost small"
                    disabled={busy}
                    aria-label={
                      off
                        ? tx('Batal cabut akses {p}', 'Keep the access of {p}', { p: name })
                        : tx('Cabut akses {p}', 'Revoke the access of {p}', { p: name })
                    }
                    onClick={() =>
                      setRevoke((r) => (off ? r.filter((k) => k !== key) : [...r, key]))
                    }
                  >
                    {off ? tx('Batal cabut', 'Keep') : tx('Cabut', 'Revoke')}
                  </button>
                </li>
              )
            })}
          </ul>
        </>
      )}

      {datasets && (
        <label className="gh-check">
          <input
            type="checkbox"
            checked={withRelated}
            disabled={busy}
            onChange={(e) => setWithRelated(e.target.checked)}
          />{' '}
          {tx('Terapkan juga ke tabel terkait', 'Also apply to related tables')}
        </label>
      )}
      {errors.length > 0 && (
        <div className="gh-alert err" role="alert">
          {tx('{n} aset gagal diubah:', '{n} assets were not changed:', { n: errors.length })}
          <ul className="ws-names">
            {errors.map((e, i) => (
              <li key={i}>
                <strong>{e.title}</strong>: {e.text}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="gh-btn ghost" disabled={busy} onClick={onClose}>
          {tx('Batal', 'Cancel')}
        </button>
        <button
          type="button"
          className="gh-btn"
          disabled={busy || !shares || (!access && !draft.id && !revoke.length)}
          onClick={() => void apply()}
        >
          {busy
            ? tx('Menerapkan {a} dari {b}…', 'Applying {a} of {b}…', { a: done, b: assets.length })
            : tx('Terapkan', 'Apply')}
        </button>
      </div>
    </Modal>
  )
}
