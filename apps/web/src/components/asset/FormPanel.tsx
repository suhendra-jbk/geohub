import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Smartphone } from 'lucide-react'
import { can } from '../../types/portal'
import { useAuth } from '../../auth'
import { fetchForm, type FormInfo } from '../../services/api/forms'
import type { PortalAsset } from '../../types/portal'
import { getLocale, tx } from '../../i18n'
import { errMsg } from './AssetPanels'
import { SendToFieldDialog } from './SendToFieldDialog'

/** Whether a form is published, and where its answers go. */
export function FormPanel({ asset }: { asset: PortalAsset }) {
  const [form, setForm] = useState<FormInfo | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const { user } = useAuth()
  useEffect(() => {
    let alive = true
    fetchForm(asset.id)
      .then((f) => alive && setForm(f))
      .catch((e) => alive && setErr(errMsg(e)))
    return () => {
      alive = false
    }
  }, [asset.id])
  if (err) return <div className="gh-alert err">{err}</div>
  if (!form) return null
  const p = form.published
  const asked = p?.definition.questions.filter((q) => q.type !== 'section').length
  return (
    <section className="panel">
      <h2 className="ad-h">{tx('Formulir', 'Form')}</h2>
      {form.dataset_state === 'deleted' && (
        <div className="gh-alert err">
          {tx(
            'Dataset formulir ini sudah dihapus, jadi formulirnya tidak bisa diisi.',
            'The dataset of this form was deleted, so the form cannot be filled in.'
          )}
        </div>
      )}
      <p>
        {p
          ? tx(
              'Versi {v}, terbit {t}, {n} pertanyaan.',
              'Version {v}, published {t}, {n} questions.',
              {
                v: p.version,
                t: new Date(p.published_at).toLocaleString(getLocale(), {
                  dateStyle: 'medium',
                  timeStyle: 'short'
                }),
                n: asked ?? 0
              }
            )
          : tx('Belum terbit.', 'Not published yet.')}{' '}
        {p && form.changed && tx('Ada perubahan yang belum terbit.', 'It has unpublished changes.')}
      </p>
      <p>
        {form.dataset_state === 'ok' && form.dataset_id && (
          <>
            {tx('Jawaban tersimpan di dataset', 'Answers are stored in the dataset')}{' '}
            <Link to={`/catalogue/item/${form.dataset_id}`}>{form.dataset_title}</Link>.
          </>
        )}
        {form.dataset_state === 'no_access' &&
          tx(
            'Anda tidak punya akses ke dataset formulir ini.',
            'You have no access to the dataset of this form.'
          )}
        {form.dataset_state === 'none' &&
          tx('Datasetnya dibuat saat formulir terbit.', 'Its dataset is created on publishing.')}
      </p>
      <p className="gh-muted small">
        {tx(
          'Membagikan formulir tidak membagikan datasetnya. Petugas butuh izin edit di dataset.',
          'Sharing a form does not share its dataset. Officers need edit permission on the dataset.'
        )}
      </p>
      {p && form.dataset_state === 'ok' && form.dataset_id && can(user, 'content:create') && (
        <button
          className="gh-btn ghost"
          style={{ marginTop: 'var(--space-3)' }}
          onClick={() => setSending(true)}
        >
          <Smartphone size={15} strokeWidth={1.75} />{' '}
          {tx('Kirim ke GeoHub Field', 'Send to GeoHub Field')}
        </button>
      )}
      {sending && form.dataset_id && (
        <SendToFieldDialog
          form={asset}
          datasetId={form.dataset_id}
          onClose={() => setSending(false)}
        />
      )}
    </section>
  )
}
