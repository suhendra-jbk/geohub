import { outcomeOf } from '../../field/unsent'
import { tx } from '../../i18n'

/** Says that a record was saved, and after the sync what came of it. */
export function announceSaved(
  id: string,
  sync: Promise<unknown>,
  onMessage: (text: string, done?: boolean) => void
) {
  onMessage(tx('Tersimpan di perangkat.', 'Saved on this device.'), true)
  void sync
    .then(() => outcomeOf(id))
    .then((o) => {
      if (o === 'sent') onMessage(tx('Tersimpan dan terkirim.', 'Saved and sent.'), true)
      if (o === 'issue')
        onMessage(
          tx(
            'Tersimpan, tetapi perlu diperiksa. Lihat “Masalah sinkron”.',
            'Saved, but it needs a look. See “Sync issues”.'
          )
        )
    })
}
