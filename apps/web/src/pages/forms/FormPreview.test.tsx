// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { formTemplates } from '../../forms/templates'
import { button, click, control, draw, erase, type } from '../../test/dom'
import { FormPreview } from './FormPreview'

afterEach(erase)

const labels = () =>
  Array.from(document.querySelectorAll('.field-form .field-label, .field-form label > span')).map(
    (e) => e.textContent?.replace(/ \*$/, '')
  )
const handover = () =>
  formTemplates()
    .find((t) => t.id === 'handover')!
    .build()

it('shows a question when its condition is met, and asks for it then', async () => {
  await draw(<FormPreview title="Serah terima" definition={handover()} target={null} />)
  expect(labels()).not.toContain('Kekurangannya')
  await click(control('Diterima lengkap').querySelectorAll('input')[1])
  expect(labels()).toContain('Kekurangannya')
  await click(button('Coba simpan'))
  expect(document.querySelector('.field-note.err')?.textContent).toBe(
    'Wajib diisi: Tanggal, Barang atau pekerjaan, Kekurangannya, Nama penerima, Tanda tangan penerima'
  )
  await click(control('Diterima lengkap').querySelectorAll('input')[0])
  expect(labels()).not.toContain('Kekurangannya')
})

it('uses the choices and ranges of the dataset', async () => {
  const target = {
    title: 'D',
    geometry: null,
    fields: [
      {
        name: 'n',
        dataType: 'integer' as const,
        defaultValue: 3,
        domain: { type: 'range' as const, min: 1, max: 5 }
      }
    ]
  }
  const definition = {
    questions: [{ id: 'q', type: 'number' as const, label: 'Jumlah', column: 'n' }]
  }
  await draw(<FormPreview title="F" definition={definition} target={target} />)
  expect(control('Jumlah')).toMatchObject({ value: '3', min: '1', max: '5' })
  await type(control('Jumlah'), '9')
  await click(button('Coba simpan'))
  expect(document.body.textContent).toContain('Di luar rentang: Jumlah')
})
